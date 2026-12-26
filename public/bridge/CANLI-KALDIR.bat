@echo off
chcp 65001 >nul
REM ============================================================
REM  NaturelSatisCanli - dakikalik canli aktarimi KALDIRIR (cift tikla)
REM  Saatlik goreve (NaturelSatisKopru) DOKUNMAZ; satislar saatte bir gelmeye devam eder.
REM ============================================================
net session >nul 2>&1
if %errorlevel% neq 0 (
  echo Yonetici izni gerekiyor; birazdan bir izin penceresi acilacak, "Evet" de.
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
cd /d "%~dp0"
echo Dakikalik gorev kaldiriliyor...
schtasks /End /TN NaturelSatisCanli >nul 2>&1
schtasks /Delete /TN NaturelSatisCanli /F
if exist "kopru_kilit.lock" del /f /q "kopru_kilit.lock"
echo.
echo Saatlik gorevin durumu (dokunulmadi):
schtasks /Query /TN NaturelSatisKopru /FO LIST
echo.
echo BITTI. Kapatmak icin bir tusa bas.
pause
