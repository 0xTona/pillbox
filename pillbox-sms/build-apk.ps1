# Windows only. The signing key and DPAPI-protected password stay outside the project.
$ErrorActionPreference = 'Stop'
$previousJava = $env:JAVA_HOME
$previousAndroid = $env:ANDROID_HOME
Push-Location $PSScriptRoot
try {
    if (Test-Path 'C:\Program Files\Android\Android Studio\jbr\bin\java.exe') {
        $env:JAVA_HOME = 'C:\Program Files\Android\Android Studio\jbr'
    }
    if (-not $env:ANDROID_HOME) { $env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk" }
    $tools = Join-Path $env:ANDROID_HOME 'build-tools\36.0.0'
    $keytool = Join-Path $env:JAVA_HOME 'bin\keytool.exe'
    $signer = Join-Path $tools 'apksigner.bat'
    if (-not (Test-Path $signer) -or -not (Test-Path $keytool)) {
        throw 'Install Android SDK Build-Tools 36.0.0 and JDK 17+ first.'
    }
    & .\gradlew.bat testDebugUnitTest assembleRelease
    if ($LASTEXITCODE -ne 0) { throw 'Gradle build failed.' }

    $folder = Join-Path $env:LOCALAPPDATA 'PillboxSms\Signing'
    $key = Join-Path $folder 'release.p12'
    $password = Join-Path $folder 'password.dpapi'
    if (-not (Test-Path $folder)) { New-Item -ItemType Directory -Path $folder | Out-Null }
    if (-not (Test-Path $password)) {
        if (Test-Path $key) { throw 'Missing password file. Restore signing credentials before proceeding.' }
        $bytes = New-Object byte[] 32
        $random = [Security.Cryptography.RandomNumberGenerator]::Create()
        $random.GetBytes($bytes)
        $random.Dispose()
        [Convert]::ToBase64String($bytes) | ConvertTo-SecureString -AsPlainText -Force |
            ConvertFrom-SecureString | Set-Content -LiteralPath $password -Encoding ASCII
    }
    $secret = Get-Content -LiteralPath $password | ConvertTo-SecureString
    $env:PILLBOX_SIGNING_PASSWORD = [Net.NetworkCredential]::new('', $secret).Password
    if (-not (Test-Path $key)) {
        & $keytool -genkeypair -alias pillbox -keystore $key -storetype PKCS12 -keyalg RSA -keysize 3072 -validity 10000 -dname 'CN=Pillbox SMS' -storepass:env PILLBOX_SIGNING_PASSWORD
        if ($LASTEXITCODE -ne 0) { throw 'Signing key creation failed.' }
    }
    $apk = Join-Path $PSScriptRoot 'PillboxSMS.apk'
    & $signer sign --ks $key --ks-key-alias pillbox --ks-pass env:PILLBOX_SIGNING_PASSWORD --v4-signing-enabled false --out $apk 'app\build\outputs\apk\release\app-release-unsigned.apk'
    if ($LASTEXITCODE -ne 0) { throw 'Signing failed.' }
    & $signer verify --verbose $apk
    if ($LASTEXITCODE -ne 0) { throw 'Verification failed.' }
    Get-FileHash -LiteralPath $apk -Algorithm SHA256
} finally {
    $env:PILLBOX_SIGNING_PASSWORD = $null
    $env:JAVA_HOME = $previousJava
    $env:ANDROID_HOME = $previousAndroid
    Pop-Location
}
