@echo off
start "junha-question" powershell.exe -NoProfile -NoExit -ExecutionPolicy Bypass -File "%~dp0windows.ps1" -OpenBrowser
