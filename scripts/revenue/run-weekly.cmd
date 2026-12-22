@echo off
rem Weekly revenue snapshot. Registered as Windows task "kimito-revenue-weekly" (Mon 09:00, StartWhenAvailable).
rem Runs the code from the main-only worktree (github\_worktrees\web-ios-android\main-latest) so a branch
rem checked out in the working copy never changes what is measured. Falls back to the working copy if missing.
rem The key stays in the working copy's .env (gitignored). The snapshot is copied back to the working copy.
rem Exits with the collector's exit code so the task shows a failure when the collection fails.
setlocal
for %%I in ("%~dp0..\..") do set "REPO=%%~fI"
for %%I in ("%REPO%\..") do set "GH=%%~fI"
set "MAIN=%GH%\_worktrees\web-ios-android\main-latest"
set "LOG=%GH%\_scratch\revenue-collect.log"
if not exist "%GH%\_scratch" mkdir "%GH%\_scratch"
echo ===== %date% %time% >> "%LOG%"
rem Create the main-only worktree once if it is missing (same layout as templates/hooks-relay main-latest).
if not exist "%MAIN%\.git" git -C "%REPO%" fetch -q origin main >> "%LOG%" 2>&1
if not exist "%MAIN%\.git" git -C "%REPO%" worktree add --detach "%MAIN%" origin/main >> "%LOG%" 2>&1
if exist "%MAIN%\.git" if not exist "%MAIN%\.keep-worktree" type nul > "%MAIN%\.keep-worktree"
set "RUN=%REPO%"
if exist "%MAIN%\.git" set "RUN=%MAIN%"
if "%RUN%"=="%MAIN%" git -C "%MAIN%" fetch -q origin main >> "%LOG%" 2>&1
if "%RUN%"=="%MAIN%" git -C "%MAIN%" checkout -q --detach origin/main >> "%LOG%" 2>&1
echo run-from=%RUN% >> "%LOG%"
cd /d "%RUN%"
node --env-file="%REPO%\.env" scripts\revenue\collect-revenue-snapshot.mjs >> "%LOG%" 2>&1
set "RC=%errorlevel%"
if not "%RUN%"=="%REPO%" if exist "%RUN%\.revenue-snapshot.json" copy /y "%RUN%\.revenue-snapshot.json" "%REPO%\.revenue-snapshot.json" > nul
rem Deliver a short summary to the private Issue (kimito-link/ai-hub, label revenue-weekly). Does not change RC.
if exist "%RUN%\.revenue-snapshot.json" node "%RUN%\scripts\revenue\post-weekly-summary.mjs" --snapshot "%RUN%\.revenue-snapshot.json" >> "%LOG%" 2>&1
echo exit=%RC% >> "%LOG%"
exit /b %RC%
