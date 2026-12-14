# PCOpt-Common.ps1 - shared helpers for Apply / Verify / Rollback.
# Dot-source only. English comments only (Japanese breaks under Shift-JIS on PowerShell 5.1).
# State model: every change Apply makes is appended to <BackupDir>\applied.json as
#   { id, kind, target, name, before, after, ok, note, needsAdmin }
# kind = refresh | regdword | startup | runmove | task. runmove also has backupKey (where the Run value went);
# its "before" is the StartupApproved flag before Apply (base64 or null), like kind = startup.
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

if (-not ('PcOptDispDev' -as [type])) {
Add-Type @'
using System; using System.Runtime.InteropServices;
public class PcOptDispDev {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Ansi)] public struct DD { public int cb;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=32)] public string Name; [MarshalAs(UnmanagedType.ByValTStr, SizeConst=128)] public string Str; public int Flags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=128)] public string Id; [MarshalAs(UnmanagedType.ByValTStr, SizeConst=128)] public string Key; }
  [DllImport("user32.dll", CharSet=CharSet.Ansi)] static extern bool EnumDisplayDevices(string dev, int i, ref DD dd, int f);
  // Adapter name of a display (e.g. "NVIDIA GeForce RTX 4070 Ti", "Trigger 6 External Graphics", "Miracast display port driver V3").
  public static string Adapter(string dev) { for (int i = 0; i < 32; i++) { var d = new DD(); d.cb = Marshal.SizeOf(d); if (!EnumDisplayDevices(null, i, ref d, 0)) break; if (d.Name == dev) return d.Str; } return ""; }
  // Monitor hardware id, e.g. MONITOR\DELF049\{...}\0001.
  public static string Monitor(string dev) { var d = new DD(); d.cb = Marshal.SizeOf(d); return EnumDisplayDevices(dev, 0, ref d, 0) ? d.Id : ""; } }
'@
}

function Get-PCOptDisplays {
  Add-Type -AssemblyName System.Windows.Forms
  [System.Windows.Forms.Screen]::AllScreens | ForEach-Object {
    [pscustomobject]@{ Device = $_.DeviceName; Primary = $_.Primary
      Current = [PcOptDispSet]::Current($_.DeviceName); Max = [PcOptDispSet]::MaxAtCurrentRes($_.DeviceName)
      Adapter = [PcOptDispDev]::Adapter($_.DeviceName); Monitor = [PcOptDispDev]::Monitor($_.DeviceName) } }
}

# Which displays Apply may raise. Seen 2026-12-14: taking "the highest rate the driver lists" had set two
# 60 Hz office panels (Dell P1914S) to 75 Hz and a Dell on a USB display adapter (Trigger 6) to 100 Hz,
# and the Dell screens flickered. The driver's list includes range-limit modes a panel accepts but does
# not show cleanly, and a USB / wireless adapter compresses frames over a link that cannot keep up.
# So only a display on a real GPU whose top mode is a true high-refresh mode (100 Hz or more) is raised.
$script:PCOptMinHighRefreshHz = 100
function Test-PCOptRefreshRaisable($d) {
  if ($d.Max -le $d.Current) { return 'already at max' }
  if ($d.Adapter -notmatch 'NVIDIA|AMD|Radeon|Intel\(R\) (UHD|Iris|Arc|HD)') { return "adapter is not a GPU ($($d.Adapter))" }
  if ($d.Max -lt $script:PCOptMinHighRefreshHz) { return "top mode $($d.Max) Hz is a range-limit mode, not a high-refresh panel" }
  return ''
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

# Run-value move (kind = runmove). Seen 2026-12-14: Webex (CiscoSpark), Edge, Acrobat Synchronizer and Chrome
# rewrite their own HKCU Run value at every start and erase the StartupApproved flag with it, so flag 3 does not
# hold. Moving the Run value out to HKCU\Software\ClaudePCOpt\RunDisabled-<yyyyMMdd> does hold (30+ min, survives
# app start). The value is copied with its registry type (REG_EXPAND_SZ is kept unexpanded) and only then removed.
$script:PCOptRunKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$script:PCOptMoveRoot = 'HKCU:\Software\ClaudePCOpt'
function Get-PCOptMoveKey { Join-Path $script:PCOptMoveRoot ('RunDisabled-' + (Get-Date -Format 'yyyyMMdd')) }

# Raw value + type of one registry value, or $null when the key or value is missing.
function Get-PCOptRawValue([string]$Path, [string]$Name) {
  $k = Get-Item -Path $Path -ErrorAction SilentlyContinue
  if ($null -eq $k -or $k.GetValueNames() -notcontains $Name) { return $null }
  [pscustomobject]@{ value = $k.GetValue($Name, $null, 'DoNotExpandEnvironmentNames'); type = [string]$k.GetValueKind($Name) }
}

function Set-PCOptRawValue([string]$Path, [string]$Name, $Entry) {
  New-Item -Path $Path -Force -ErrorAction SilentlyContinue | Out-Null
  New-ItemProperty -Path $Path -Name $Name -Value $Entry.value -PropertyType $Entry.type -Force -ErrorAction Stop | Out-Null
}

# Newest RunDisabled-* key that holds $Name (also finds a move done by hand before this was scripted).
function Find-PCOptRunBackup([string]$Name) {
  foreach ($c in @(Get-ChildItem -Path $script:PCOptMoveRoot -ErrorAction SilentlyContinue | Where-Object { $_.PSChildName -like 'RunDisabled-*' } | Sort-Object PSChildName -Descending)) {
    $key = Join-Path $script:PCOptMoveRoot $c.PSChildName
    $e = Get-PCOptRawValue $key $Name
    if ($e) { return [pscustomobject]@{ key = $key; value = $e.value; type = $e.type } }
  }
  $null
}

# Copy Run\$Name to $BackupKey, check the copy, then delete it from Run. Returns $true when Run no longer has it
# and the backup holds it. Nothing is deleted unless the copy reads back identical.
function Move-PCOptRunValue([string]$Name, [string]$BackupKey) {
  $e = Get-PCOptRawValue $script:PCOptRunKey $Name
  if ($null -eq $e) { return $null -ne (Get-PCOptRawValue $BackupKey $Name) }
  Set-PCOptRawValue $BackupKey $Name $e
  $copy = Get-PCOptRawValue $BackupKey $Name
  if ($null -eq $copy -or "$($copy.value)" -ne "$($e.value)") { return $false }
  Remove-ItemProperty -Path $script:PCOptRunKey -Name $Name -ErrorAction SilentlyContinue
  $null -eq (Get-PCOptRawValue $script:PCOptRunKey $Name)
}

# Put a moved value back into Run (unless the app already wrote a fresh one) and drop it from the backup key.
function Restore-PCOptRunValue([string]$Name, [string]$BackupKey) {
  $e = Get-PCOptRawValue $BackupKey $Name
  if ($null -eq (Get-PCOptRawValue $script:PCOptRunKey $Name)) {
    if ($null -eq $e) { throw "no value $Name in $BackupKey and none in Run" }
    Set-PCOptRawValue $script:PCOptRunKey $Name $e
  }
  if ($e) { Remove-ItemProperty -Path $BackupKey -Name $Name -ErrorAction SilentlyContinue }
  $k = Get-Item -Path $BackupKey -ErrorAction SilentlyContinue
  if ($k -and $k.ValueCount -eq 0 -and $k.SubKeyCount -eq 0) { Remove-Item -Path $BackupKey -ErrorAction SilentlyContinue }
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
