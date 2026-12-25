#include <Arduino.h>
#include <ArduinoJson.h>
#include <DHT.h>
#include <MQTT.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <esp_timer.h>
#include <sys/time.h>

// ESP32 NodeMCU. Fill in before uploading.
constexpr char WIFI_SSID[] = "normie";
constexpr char WIFI_PASSWORD[] = "normie6996";
constexpr char DEVICE_ID[] = "ESP32-01";  // Must match the box registered in the dashboard.
constexpr char MQTT_HOST[] = "10.249.6.222";
constexpr uint16_t MQTT_PORT = 1883;
constexpr char MQTT_USER[] = "pillbox";
constexpr char MQTT_PASSWORD[] = "phong";
constexpr bool MQTT_TLS = false;
constexpr char MQTT_CA[] = "";  // PEM for the broker when MQTT_TLS is true.

constexpr uint8_t TRIG_PIN = 25;
constexpr uint8_t ECHO_PIN = 26;
constexpr uint8_t DHT_PIN = 27;
constexpr uint8_t LED_PIN = 23;
constexpr uint8_t BUZZER_PIN = 33;
constexpr bool BUZZER_ACTIVE_LOW = true; // Set true for a LOW-trigger input.
constexpr uint8_t BUZZER_ON = BUZZER_ACTIVE_LOW ? LOW : HIGH;
constexpr uint8_t BUZZER_OFF = BUZZER_ACTIVE_LOW ? HIGH : LOW;
constexpr int64_t BUZZER_TEST_MS = 500;
constexpr int64_t BUZZER_DOSE_ON_MS = 500;
constexpr int64_t BUZZER_DOSE_OFF_MS = 500;
constexpr float OPEN_CM = 13.0f;
constexpr float CLOSED_CM = 12.5f;
// Enable only if testing shows a repeatable loss of echo with the lid open.
constexpr bool NO_ECHO_MEANS_OPEN = false;
constexpr float DEFAULT_HOT_C = 35.0f;

char commandTopic[128], lidTopic[128], temperatureTopic[128], statusTopic[128], configTopic[128];

enum class Lid : uint8_t { Unknown, Closed, Open };
struct Event {
  const char *topic;
  char body[256];
};
enum class Action : uint8_t { Start, Test, Stop, Configure };
enum class BuzzerMode : uint8_t { Idle, Test, Dose };
struct Command {
  Action action;
  float thresholdC;
};
struct Sensors {
  Lid lid = Lid::Unknown;
  float temperature = NAN;
  float humidity = NAN;
  bool hot = false;
};

DHT dht(DHT_PIN, DHT11);
WiFiClient plainClient;
WiFiClientSecure secureClient;
MQTTClient mqtt(512);
QueueHandle_t events;
QueueHandle_t commands;
portMUX_TYPE sensorLock = portMUX_INITIALIZER_UNLOCKED;
Sensors sensors;
char clientId[32];
float hotThreshold = DEFAULT_HOT_C;
int64_t lastReminderMinute = -1;
int64_t beepStartedAt = 0;
BuzzerMode buzzerMode = BuzzerMode::Idle;

int64_t epochMs() {
  timeval now;
  gettimeofday(&now, nullptr);
  return now.tv_sec >= 1700000000 ? int64_t(now.tv_sec) * 1000 + now.tv_usec / 1000 : 0;
}

const char *lidLabel(Lid state) {
  if (state == Lid::Open) return "open";
  if (state == Lid::Closed) return "closed";
  return "unknown";
}

Sensors readSnapshot() {
  portENTER_CRITICAL(&sensorLock);
  Sensors result = sensors;
  portEXIT_CRITICAL(&sensorLock);
  return result;
}

void queueEvent(const char *topic, const JsonDocument &data) {
  Event event{};
  event.topic = topic;
  serializeJson(data, event.body);
  if (xQueueSend(events, &event, 0) != pdPASS) Serial.println("MQTT event queue full");
}

bool isoTimestamp(char (&buffer)[32], int64_t timestamp) {
  if (!timestamp) return false;
  time_t seconds = timestamp / 1000;
  tm utc{};
  if (!gmtime_r(&seconds, &utc)) return false;
  char date[22];
  if (!strftime(date, sizeof(date), "%Y-%m-%dT%H:%M:%S", &utc)) return false;
  snprintf(buffer, sizeof(buffer), "%s.%03uZ", date, unsigned(timestamp % 1000));
  return true;
}

void onMqttMessage(String &topic, String &payload) {
  Command command{};
  if (topic == configTopic && payload.length() <= 250) {
    JsonDocument data;
    if (deserializeJson(data, payload) || !data["temperature_threshold"].is<float>()) return;
    command.action = Action::Configure;
    command.thresholdC = data["temperature_threshold"].as<float>();
    if (!isfinite(command.thresholdC) || command.thresholdC < -273.15f ||
        command.thresholdC > 125) return;
  } else if (topic == commandTopic) {
      Serial.print("[MQTT] Lenh coi nhan duoc: ");
      Serial.println(payload);
      if (payload == "ON") command.action = Action::Start;
      else if (payload == "TEST") command.action = Action::Test;
      else if (payload == "OFF") command.action = Action::Stop;
      else return;
  } else {
    return;
  }
  if (xQueueSend(commands, &command, 0) != pdPASS) {
    Serial.println("[MQTT] Hang doi lenh day");
  }
}

void stopBuzzer() {
  buzzerMode = BuzzerMode::Idle;
  digitalWrite(BUZZER_PIN, BUZZER_OFF);
}

void updateBuzzer() {
  if (buzzerMode == BuzzerMode::Idle) return;
  const int64_t elapsed = esp_timer_get_time() / 1000 - beepStartedAt;
  if (buzzerMode == BuzzerMode::Test) {
    if (elapsed >= BUZZER_TEST_MS) stopBuzzer();
    return;
  }
  const int64_t period = BUZZER_DOSE_ON_MS + BUZZER_DOSE_OFF_MS;
  digitalWrite(BUZZER_PIN, elapsed % period < BUZZER_DOSE_ON_MS ? BUZZER_ON : BUZZER_OFF);
}

void processCommands() {
  Command command;
  while (xQueueReceive(commands, &command, 0) == pdPASS) {
    if (command.action == Action::Configure) {
      hotThreshold = command.thresholdC;
      continue;
    }
    if (command.action == Action::Stop) {
      stopBuzzer();
      Serial.println("[COI] Da tat - lenh OFF");
      continue;
    }
    const bool isTest = command.action == Action::Test;
    if (isTest) {
      if (buzzerMode != BuzzerMode::Idle) {
        Serial.println("[COI] Bo qua TEST: coi dang hoat dong");
        continue;
      }
    } else {
      const int64_t wallTime = epochMs();
      if (wallTime == 0) {
        Serial.println("[COI] Bo qua lenh ON: chua dong bo gio NTP");
        continue;
      }
      const int64_t reminderMinute = wallTime / 60000;
      if (lastReminderMinute == reminderMinute) continue;
      lastReminderMinute = reminderMinute;
    }
    buzzerMode = isTest ? BuzzerMode::Test : BuzzerMode::Dose;
    beepStartedAt = esp_timer_get_time() / 1000;
    digitalWrite(BUZZER_PIN, BUZZER_ON);
    Serial.println(isTest ? "[COI] Da bat - lenh TEST" : "[COI] Da bat - lenh ON");
  }
}

float measureDistance() {
  digitalWrite(TRIG_PIN, LOW);
  delayMicroseconds(3);
  digitalWrite(TRIG_PIN, HIGH);
  delayMicroseconds(12);
  digitalWrite(TRIG_PIN, LOW);
  unsigned long width = pulseIn(ECHO_PIN, HIGH, 30000);
  return width == 0 ? NAN : width * 0.0343f / 2;
}

void sampleLid() {
  static Lid lastKnown = Lid::Unknown;
  static Lid candidate = Lid::Unknown;
  static uint8_t consecutive = 0;
  const float cm = measureDistance();
  static uint32_t lastDistanceLog = 0;
  const uint32_t now = millis();
  // if (now - lastDistanceLog >= 500) {
  //   lastDistanceLog = now;
  //   if (isfinite(cm)) Serial.printf("[HY-SRF05] Khoang cach: %.2f cm\n", cm);
  //   else Serial.println("[HY-SRF05] Khong nhan duoc phan hoi ECHO");
  // }
  Lid next = Lid::Unknown;
  if (!isfinite(cm)) {
    if (NO_ECHO_MEANS_OPEN) next = Lid::Open;
  } else if (cm >= 2 && cm <= 450) {
    next = cm >= OPEN_CM ? Lid::Open : cm <= CLOSED_CM ? Lid::Closed : lastKnown;
  }
  if (next != candidate) {
    candidate = next;
    consecutive = 0;
  }
  if (consecutive < 3) ++consecutive;

  portENTER_CRITICAL(&sensorLock);
  const Lid previous = sensors.lid;
  if (consecutive == 3) sensors.lid = candidate;
  portEXIT_CRITICAL(&sensorLock);
  if (consecutive < 3 || candidate == previous || candidate == Lid::Unknown) return;
  const bool opened = candidate == Lid::Open && lastKnown == Lid::Closed;
  lastKnown = candidate;
  if (!opened) return;
  if (buzzerMode == BuzzerMode::Dose) stopBuzzer();
  char timestamp[32];
  if (!isoTimestamp(timestamp, epochMs())) return;
  JsonDocument data;
  data["p_opened_at"] = timestamp;
  queueEvent(lidTopic, data);
}

void sampleTemperature() {
  float temperature = dht.readTemperature();
  float humidity = dht.readHumidity();
  const bool valid = isfinite(temperature);
  const bool wasHot = readSnapshot().hot;
  const bool hot = valid ? temperature > hotThreshold : wasHot;
  digitalWrite(LED_PIN, hot ? HIGH : LOW);
  portENTER_CRITICAL(&sensorLock);
  sensors.temperature = temperature;
  sensors.humidity = humidity;
  sensors.hot = hot;
  portEXIT_CRITICAL(&sensorLock);
}

bool publishSnapshot(bool health) {
  Sensors current = readSnapshot();
  JsonDocument data;
  char timestamp[32];
  if (!isoTimestamp(timestamp, epochMs())) return false;
  if (health) {
    data["online"] = true;
    data["measured_at"] = timestamp;
    data["lid"] = lidLabel(current.lid);
    data["led_on"] = current.hot;
  } else {
    if (!isfinite(current.temperature)) return false;
    data["p_measured_at"] = timestamp;
    data["p_temperature_c"] = current.temperature;
    if (isfinite(current.humidity)) data["p_humidity_pct"] = current.humidity;
  }
  char payload[256];
  serializeJson(data, payload);
  return mqtt.publish(health ? statusTopic : temperatureTopic, payload, health, 1);
}

void networkTask(void *) {
  uint32_t lastConnect = millis() - 5000;
  uint32_t lastHealth = millis() - 10000;
  uint32_t lastTemperature = millis() - 60000;
  int previousWifiStatus = -1;
  bool clockReported = false;
  bool heartbeatReported = false;
  while (true) {
    const uint32_t now = millis();
    const int wifiStatus = WiFi.status();
    if (wifiStatus != previousWifiStatus) {
      previousWifiStatus = wifiStatus;
      if (wifiStatus == WL_CONNECTED) {
        Serial.print("[WiFi] Da ket noi, IP ESP32: ");
        Serial.println(WiFi.localIP());
        if (!epochMs()) Serial.println("[NTP] Dang cho dong bo gio");
      } else {
        Serial.printf("[WiFi] Chua ket noi, status=%d\n", wifiStatus);
      }
    }
    if (wifiStatus == WL_CONNECTED) {
      if (!clockReported && epochMs()) {
        clockReported = true;
        Serial.println("[NTP] Da dong bo gio");
      }
      if (!mqtt.connected() && now - lastConnect >= 5000 && (!MQTT_TLS || epochMs())) {
        lastConnect = now;
        if (mqtt.connect(clientId, MQTT_USER, MQTT_PASSWORD)) {
          Serial.printf("[MQTT] Da ket noi %s:%u, client=%s\n",
                        MQTT_HOST, (unsigned)MQTT_PORT, clientId);
          if (mqtt.subscribe(commandTopic, 1) && mqtt.subscribe(configTopic, 1)) {
            Serial.printf("[MQTT] Dang nghe %s\n", commandTopic);
            heartbeatReported = false;
            lastHealth = now - 10000;
          } else {
            Serial.printf("[MQTT] Subscribe that bai, error=%d\n", (int)mqtt.lastError());
            mqtt.disconnect();
          }
        } else {
          Serial.printf("[MQTT] Ket noi %s:%u that bai, error=%d, code=%d\n",
                        MQTT_HOST, (unsigned)MQTT_PORT, (int)mqtt.lastError(), (int)mqtt.returnCode());
        }
      }
      const bool connected = mqtt.connected();
      const bool working = connected && mqtt.loop();
      if (connected && !working) Serial.printf("[MQTT] Mat ket noi, error=%d\n", (int)mqtt.lastError());
      if (working) {
        Event event;
        if (xQueuePeek(events, &event, 0) == pdPASS && mqtt.publish(event.topic, event.body, false, 1)) {
          xQueueReceive(events, &event, 0);
        }
        if (now - lastHealth >= 10000 && publishSnapshot(true)) {
          lastHealth = now;
          if (!heartbeatReported) {
            heartbeatReported = true;
            Serial.printf("[MQTT] Da gui heartbeat: %s\n", statusTopic);
          }
        }
        if (now - lastTemperature >= 60000 && publishSnapshot(false)) {
          lastTemperature = now;
        }
      }
    }
    vTaskDelay(pdMS_TO_TICKS(20));
  }
}

void setup() {
  Serial.begin(115200);
  Serial.printf("[BOOT] Pillbox %s - chan doan WiFi/MQTT\n", DEVICE_ID);
  pinMode(TRIG_PIN, OUTPUT);
  pinMode(ECHO_PIN, INPUT);
  pinMode(LED_PIN, OUTPUT);
  pinMode(BUZZER_PIN, OUTPUT);
  digitalWrite(TRIG_PIN, LOW);
  digitalWrite(LED_PIN, LOW);
  stopBuzzer();
  dht.begin();

  events = xQueueCreate(32, sizeof(Event));
  commands = xQueueCreate(8, sizeof(Command));
  if (!events || !commands) {
    Serial.println("Cannot allocate MQTT queues");
    return;
  }
  snprintf(commandTopic, sizeof(commandTopic), "pillbox/%s/buzzer/cmd", DEVICE_ID);
  snprintf(lidTopic, sizeof(lidTopic), "pillbox/%s/lid/open", DEVICE_ID);
  snprintf(temperatureTopic, sizeof(temperatureTopic), "pillbox/%s/temperature", DEVICE_ID);
  snprintf(statusTopic, sizeof(statusTopic), "pillbox/%s/status", DEVICE_ID);
  snprintf(configTopic, sizeof(configTopic), "pillbox/%s/config", DEVICE_ID);
  snprintf(clientId, sizeof(clientId), "pillbox-%012llx", (unsigned long long)ESP.getEfuseMac());
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  configTime(0, 0, "pool.ntp.org", "time.google.com");
  if (MQTT_TLS) secureClient.setCACert(MQTT_CA);
  Client &transport = MQTT_TLS ? static_cast<Client &>(secureClient) : static_cast<Client &>(plainClient);
  mqtt.begin(MQTT_HOST, MQTT_PORT, transport);
  mqtt.setKeepAlive(15);
  mqtt.setTimeout(1500);
  mqtt.setWill(statusTopic, "{\"online\":false}", true, 1);
  mqtt.onMessage(onMqttMessage);
  if (xTaskCreate(networkTask, "pillbox-net", 8192, nullptr, 1, nullptr) != pdPASS) {
    Serial.println("Cannot start MQTT task");
  }
}

void loop() {
  static uint32_t lastLid = 0;
  static uint32_t lastTemperature = 0;
  const uint32_t now = millis();
  updateBuzzer();
  if (commands) processCommands();
  if (events && now - lastLid >= 100) {
    lastLid = now;
    sampleLid();
  }
  if (now - lastTemperature >= 2500) {
    lastTemperature = now;
    sampleTemperature();
  }
  delay(5);
}
