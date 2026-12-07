# PCOpt-Common.ps1 - shared helpers for Apply / Verify / Rollback.
# Dot-source only. English comments only (Japanese breaks under Shift-JIS on PowerShell 5.1).
# State model: every change Apply makes is appended to <BackupDir>\applied.json as
#   { id, kind, target, name, before, after, ok, note, needsAdmin }
# Verify re-reads the live value and compares with "after"; Rollback writes "before" back.

Set-StrictMode -Off

if (-not ('PcOptDispSet' -as [type])) {
Add-Type @'
using System; using System.Runtime.InteropServices;
public class PcOptDispSet {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Ansi)] public struct DEVMODE {
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=32)] public string dmDeviceName; public short dmSpecVersion, dmDriverVersion, dmSize, dmDriverExtra; public int dmFields;
    public int dmPositionX, dmPositionY, dmDisplayOrientation, dmDisplayFixedOutput; public short dmColor, dmDuplex, dmYResolution, dmTTOption, dmCollate;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=32)] public string dmFormName; public short dmLogPixels; public int dmBitsPerPel, dmPelsWidth, dmPelsHeight, dmDisplayFlags, dmDisplayFrequency;
    public int dmICMMethod, dmICMIntent, dmMediaType, dmDitherType, dmReserved1, dmReserved2, dmPanningWidth, dmPanningHeight; }
  [DllImport("user32.dll", CharSet=CharSet.Ansi)] static extern bool EnumDisplaySettings(string dev, int mode, ref DEVMODE dm);
  [DllImport("user32.dll", CharSet=CharSet.Ansi)] static extern int ChangeDisplaySettingsEx(string dev, ref DEVMODE dm, IntPtr hwnd, int flags, IntPtr lParam);
  static DEVMODE Cur(string dev) { var dm = new DEVMODE(); dm.dmSize = (short)Marshal.SizeOf(typeof(DEVMODE)); EnumDisplaySettings(dev, -1, ref dm); return dm; }
  public static int Current(string dev) { return Cur(dev).dmDisplayFrequency; }
  public static int MaxAtCurrentRes(string dev) {
    var c = Cur(dev); int max = c.dmDisplayFrequency; var dm = new DEVMODE(); dm.dmSize = (short)Marshal.SizeOf(typeof(DEVMODE));
    for (int i = 0; EnumDisplaySettings(dev, i, ref dm); i++) {
      if (dm.dmPelsWidth == c.dmPelsWidth && dm.dmPelsHeight == c.dmPelsHeight && dm.dmBitsPerPel == c.dmBitsPerPel && dm.dmDisplayFrequency > max) max = dm.dmDisplayFrequency; }
    return max; }
  // test=true only asks the driver whether the mode is valid (CDS_TEST); otherwise applies and saves to registry (CDS_UPDATEREGISTRY).
  // Returns DISP_CHANGE_* (0 = success, 1 = needs restart, negative = failure).
  public static int SetFreq(string dev, int hz, bool test) {
    var dm = Cur(dev); dm.dmDisplayFrequency = hz; dm.dmFields = 0x400000;
    return ChangeDisplaySettingsEx(dev, ref dm, IntPtr.Zero, test ? 2 : 1, IntPtr.Zero); } }
'@
}

function Get-PCOptDisplays {
  Add-Type -AssemblyName System.Windows.Forms
  [System.Windows.Forms.Screen]::AllScreens | ForEach-Object {
    [pscustomobject]@{ Device = $_.DeviceName; Primary = $_.Primary
      Current = [PcOptDispSet]::Current($_.DeviceName); Max = [PcOptDispSet]::MaxAtCurrentRes($_.DeviceName) } }
}

function Test-PCOptAdmin {
  ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Read-PCOptState([string]$Dir) {
  $f = Join-Path $Dir 'applied.json'
  if (Test-Path $f) { @((Get-Content $f -Raw -Encoding UTF8 | ConvertFrom-Json)) } else { @() }
}

function Save-PCOptState([string]$Dir, $Items) {
  $f = Join-Path $Dir 'applied.json'
  ConvertTo-Json -InputObject @($Items) -Depth 6 | Set-Content -Path $f -Encoding UTF8
}

# StartupApproved: first byte 2 = enabled, 3 = disabled (same value Task Manager writes).
$script:PCOptStartupKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run'

function Get-PCOptRegValue([string]$Path, [string]$Name) {
  $p = Get-ItemProperty -Path $Path -Name $Name -ErrorAction SilentlyContinue
  if ($null -eq $p) { $null } else { $p.$Name }
}

function Get-PCOptTaskEnabled([string]$Full) {
  $i = $Full.LastIndexOf('\'); $path = $Full.Substring(0, $i + 1); $name = $Full.Substring($i + 1)
  $t = Get-ScheduledTask -TaskPath $path -TaskName $name -ErrorAction SilentlyContinue
  if ($null -eq $t) { $null } else { $t.State -ne 'Disabled' }
}

function Set-PCOptTaskEnabled([string]$Full, [bool]$Enabled) {
  $i = $Full.LastIndexOf('\'); $path = $Full.Substring(0, $i + 1); $name = $Full.Substring($i + 1)
  if ($Enabled) { Enable-ScheduledTask -TaskPath $path -TaskName $name -ErrorAction Stop | Out-Null }
  else { Disable-ScheduledTask -TaskPath $path -TaskName $name -ErrorAction Stop | Out-Null }
}
