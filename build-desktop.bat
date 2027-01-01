@echo off
title ComicAggregator - Build & Run Desktop (Zero Docker)
color 0B

echo =====================================================================
echo    ComicAggregator - Build Angular & Run Desktop (Node.js Sieu Nhe)
echo =====================================================================
echo.

:: 1. Build Angular frontend
echo [*] Dang bien dich Angular frontend...
cd frontend
call npm run build
if %ERRORLEVEL% NEQ 0 (
    echo [ERR] Bien dich Angular that bai!
    pause
    exit /b %ERRORLEVEL%
)
cd ..

:: 2. Ensure backend-node dependencies are installed
if not exist "backend-node\node_modules" (
    echo [*] Dang cai dat thu vien backend-node...
    cd backend-node
    call npm install --omit=dev --no-audit --no-fund
    cd ..
)

:: 3. Clean stale compiled JS/CSS bundles in Neutralino resources
echo [*] Dang don dep file build cu va copy tai nguyen moi...
del /q "desktop\comic-aggregator\resources\main-*.js" 2>nul
del /q "desktop\comic-aggregator\resources\polyfills-*.js" 2>nul
del /q "desktop\comic-aggregator\resources\styles-*.css" 2>nul
del /q "desktop\comic-aggregator\resources\chunk-*.js" 2>nul
xcopy /y /e /q "frontend\dist\frontend\browser\*" "desktop\comic-aggregator\resources\"

:: 4. Copy crisp dinosaur logo as Neutralino appIcon
copy /y "frontend\public\dinosaur_logo.png" "desktop\comic-aggregator\resources\icons\appIcon.png" >nul

:: 5. Stop any old desktop instance
taskkill /f /im comic-aggregator-win_x64.exe /t 2>nul
del /q "desktop\comic-aggregator\resources.neu" 2>nul

:: 6. Launch 1-click silent Desktop (auto-starts Node backend & auto-kills on exit)
echo [+] Dang khoi chay ComicAggregator Desktop (khong can Docker)...
wscript.exe "%~dp0ComicAggregator.vbs"

echo.
echo [!] Hoan tat! Ung dung da mo voi backend Node.js sieu nhe (~70MB RAM).
timeout /t 2 >nul
exit
