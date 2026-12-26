@echo off
chcp 65001 >nul
REM ============================================================
REM  NaturelSatisCanli - canli satis ekrani icin DAKIKALIK aktarim (cift tikla)
REM  Bu dosya satis_kopru.py ve config.json ile AYNI klasorde durmali.
REM  Saatlik goreve (NaturelSatisKopru) DOKUNMAZ; yanina ikinci bir gorev kurar.
REM  Geri almak icin: CANLI-KALDIR.bat
REM ============================================================
net session >nul 2>&1
if %errorlevel% neq 0 (
  echo Yonetici izni gerekiyor; birazdan bir izin penceresi acilacak, "Evet" de.
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
cd /d "%~dp0"
if not exist "config.json" (
  echo.
  echo HATA: Bu dosya kopru klasorunde degil ^(config.json yok^).
  echo Dosyayi NaturelSatisKopru klasorunun ICINE tasi, sonra tekrar cift tikla.
  echo.
  pause
  exit /b 1
)
set "KOPRU_DIR=%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$m = '#PS-' + 'BEGIN#'; $s = (Get-Content -LiteralPath '%~f0' -Raw) -split $m, 2; Invoke-Expression $s[1]"
echo.
echo ============================================================
echo  BITTI. Bu klasordeki CANLI-KUR-sonuc.txt dosyasini
echo  Claude'a gonder. Kapatmak icin bir tusa bas.
echo ============================================================
pause
goto :eof
#PS-BEGIN#
$ErrorActionPreference = 'Continue'
$dir = $env:KOPRU_DIR.TrimEnd('\')
Set-Location -LiteralPath $dir
$task = 'NaturelSatisCanli'
Start-Transcript -Path (Join-Path $dir 'CANLI-KUR-sonuc.txt') -Force | Out-Null
Write-Host ('Tarih: ' + (Get-Date -Format 'yyyy-MM-dd HH:mm') + '  Klasor: ' + $dir)
Write-Host ('Calistiran: ' + [Security.Principal.WindowsIdentity]::GetCurrent().Name)

Write-Host ''
Write-Host '=== 1) KOPRU GUNCELLENIYOR ==='
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $u = 'https://naturel-muhasebe-7emg.vercel.app/bridge/satis_kopru.py?t=' + (Get-Random)
  Invoke-WebRequest -UseBasicParsing -Uri $u -OutFile 'satis_kopru_yeni.py'
  if ((Get-Item 'satis_kopru_yeni.py').Length -gt 20000) {
    Copy-Item -Force 'satis_kopru.py' 'satis_kopru_onceki.py' -ErrorAction SilentlyContinue
    Move-Item -Force 'satis_kopru_yeni.py' 'satis_kopru.py'
    Write-Host 'OK: kopru en guncel surume getirildi (eskisi: satis_kopru_onceki.py).'
  } else {
    Remove-Item 'satis_kopru_yeni.py' -ErrorAction SilentlyContinue
    Write-Host 'UYARI: indirilen dosya beklenenden kucuk; eski surum korunuyor.'
  }
} catch { Write-Host ('UYARI: indirilemedi (' + $_.Exception.Message + ') - eski surumle devam.') }

if (-not (Select-String -LiteralPath 'satis_kopru.py' -Pattern '--live' -SimpleMatch -Quiet)) {
  Write-Host ''
  Write-Host 'DURDU: bu satis_kopru.py canli modu (--live) tanimiyor. Gorev KURULMADI.'
  Stop-Transcript | Out-Null
  return
}

Write-Host ''
Write-Host '=== 2) DENEME CALISMASI (bugunun fisleri) ==='
$py = 'python'
if (Get-Command py -ErrorAction SilentlyContinue) { $py = 'py' }
$sw = [Diagnostics.Stopwatch]::StartNew()
& $py satis_kopru.py --live 2>&1 | Out-String | Write-Host
$rc = $LASTEXITCODE
$sw.Stop()
Write-Host ('Deneme sonucu (0 = basarili): ' + $rc + '   sure: ' + [math]::Round($sw.Elapsed.TotalSeconds, 1) + ' sn')
if (Test-Path 'satis_kopru_canli.log') { Write-Host '--- satis_kopru_canli.log (son 5 satir)'; Get-Content 'satis_kopru_canli.log' -Tail 5 | Out-String | Write-Host }
if ($rc -ne 0) {
  Write-Host ''
  Write-Host 'DURDU: deneme calismasi basarisiz. Gorev KURULMADI; saatlik aktarim aynen suruyor.'
  if (Test-Path 'satis_kopru.log') { Write-Host '--- satis_kopru.log (son 15 satir)'; Get-Content 'satis_kopru.log' -Tail 15 | Out-String | Write-Host }
  Stop-Transcript | Out-Null
  return
}

Write-Host ''
Write-Host '=== 3) CALISTIRICI DOSYALAR YAZILIYOR ==='
$bat = @'
@echo off
REM Gorev Zamanlayici bu dosyayi DAKIKADA bir calistirir. Ekran acmaz.
REM Gunluk: satis_kopru_canli.log (yalniz gonderim / hata satirlari).
cd /d "%~dp0"
where py >nul 2>&1
if %errorlevel%==0 (
  py satis_kopru.py --live >nul 2>&1
) else (
  python satis_kopru.py --live >nul 2>&1
)
'@
Set-Content -LiteralPath (Join-Path $dir 'canli.bat') -Value $bat -Encoding ASCII
$vbs = 'Set sh = CreateObject("WScript.Shell")' + "`r`n" +
       'sh.CurrentDirectory = "' + $dir + '"' + "`r`n" +
       'rc = sh.Run("cmd /c """"' + (Join-Path $dir 'canli.bat') + '""""", 0, True)' + "`r`n" +
       'WScript.Quit rc' + "`r`n"
Set-Content -LiteralPath (Join-Path $dir 'canli_gizli.vbs') -Value $vbs -Encoding ASCII
Write-Host 'OK: canli.bat + canli_gizli.vbs'

Write-Host ''
Write-Host '=== 4) GOREV KURULUYOR (09:00-22:00 arasi DAKIKADA BIR) ==='
$vbsPath = Join-Path $dir 'canli_gizli.vbs'
$who = $null
try { $who = (Get-CimInstance Win32_ComputerSystem).UserName } catch {}
if (-not $who) { $who = [Security.Principal.WindowsIdentity]::GetCurrent().Name }
Write-Host ('Gorev kullanicisi: ' + $who)

function Register-Live([string]$logonType) {
  $action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument ('"' + $vbsPath + '"') -WorkingDirectory $dir
  $daily = New-ScheduledTaskTrigger -Daily -At '09:00'
  $rep = New-ScheduledTaskTrigger -Once -At '09:00' -RepetitionInterval (New-TimeSpan -Minutes 1) -RepetitionDuration (New-TimeSpan -Hours 13)
  $daily.Repetition = $rep.Repetition
  $set = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 3)
  $principal = New-ScheduledTaskPrincipal -UserId $who -LogonType $logonType -RunLevel Highest
  Register-ScheduledTask -TaskName $task -Action $action -Trigger $daily -Settings $set -Principal $principal -Force -ErrorAction Stop | Out-Null
}
function Run-And-Wait() {
  Start-ScheduledTask -TaskName $task
  Start-Sleep -Seconds 3
  $deadline = (Get-Date).AddMinutes(3)
  while ((Get-ScheduledTask -TaskName $task).State -eq 'Running' -and (Get-Date) -lt $deadline) { Start-Sleep -Seconds 2 }
  return (Get-ScheduledTaskInfo -TaskName $task).LastTaskResult
}

$mode = $null
$result = $null
try {
  # S4U: kullanici oturumu acik olmasa da calisir, parola saklamaz.
  Register-Live 'S4U'
  $mode = 'S4U (oturum kapali olsa da calisir)'
  Write-Host ('Kuruldu: ' + $mode + ' - simdi bir kez calistiriliyor, bekle...')
  $result = Run-And-Wait
  if ($result -ne 0) {
    Write-Host ('S4U calismasi sonucu: ' + $result + ' - oturum-acik moduna geciliyor.')
    Register-Live 'Interactive'
    $mode = 'Interactive (yalniz kullanici oturumu acikken calisir)'
    Write-Host ('Kuruldu: ' + $mode + ' - simdi bir kez calistiriliyor, bekle...')
    $result = Run-And-Wait
  }
} catch {
  Write-Host ('PowerShell ile kurulamadi (' + $_.Exception.Message + ') - schtasks ile deneniyor.')
  schtasks /Create /SC DAILY /ST 09:00 /RI 1 /DU 13:00 /TN $task /TR ('wscript.exe \"' + $vbsPath + '\"') /RL HIGHEST /F 2>&1 | Out-String | Write-Host
  $mode = 'schtasks (yalniz kullanici oturumu acikken calisir)'
  schtasks /Run /TN $task | Out-Null
  Start-Sleep -Seconds 30
}

Write-Host ''
Write-Host '=== 5) SONUC ==='
Write-Host ('Mod: ' + $mode)
Write-Host ('Son calisma sonucu (0 = basarili): ' + $result)
schtasks /Query /TN $task /V /FO LIST 2>&1 | Out-String | Write-Host
Write-Host '--- satis_kopru_canli.log (son 10 satir)'
if (Test-Path 'satis_kopru_canli.log') { Get-Content 'satis_kopru_canli.log' -Tail 10 | Out-String | Write-Host }
Write-Host '--- saatlik gorev (dokunulmadi)'
schtasks /Query /TN 'NaturelSatisKopru' /FO LIST 2>&1 | Out-String | Write-Host
Stop-Transcript | Out-Null
