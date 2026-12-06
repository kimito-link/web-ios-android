@echo off
rem Weekly revenue snapshot. Registered as Windows task "kimito-revenue-weekly" (Mon 09:00, StartWhenAvailable).
rem Runs from the repo root so .env (gitignored, holds STRIPE_SECRET_KEY) is found.
rem Log goes to github\_scratch\revenue-collect.log (one level above the repo).
cd /d "%~dp0..\.."
set "LOG=%~dp0..\..\..\_scratch\revenue-collect.log"
if not exist "%~dp0..\..\..\_scratch" mkdir "%~dp0..\..\..\_scratch"
echo ===== %date% %time% >> "%LOG%"
node --env-file=.env scripts\revenue\collect-revenue-snapshot.mjs >> "%LOG%" 2>&1
echo exit=%errorlevel% >> "%LOG%"
