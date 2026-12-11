'use strict';
/**
 * 尝试把当前窗口的中文输入法切到“英文/字母”模式（Windows）。
 * 说明：网页/渲染层无法直接控制系统输入法，这里在主进程用 Win32 ImmSetConversionStatus
 * 把前台窗口的 IME 转换态设为 ALPHANUMERIC。失败时返回 ok:false，渲染层仍有物理键兜底。
 */
const { execFile } = require('child_process');

const PS_SCRIPT = `$ErrorActionPreference = 'Stop'
$src = @"
using System;
using System.Runtime.InteropServices;
public static class ImeSwitcher {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("imm32.dll")] public static extern IntPtr ImmGetContext(IntPtr hWnd);
  [DllImport("imm32.dll")] public static extern bool ImmSetConversionStatus(IntPtr hIMC, int fdwConversion, int fdwSentence);
  [DllImport("imm32.dll")] public static extern bool ImmReleaseContext(IntPtr hWnd, IntPtr hIMC);
}
"@
Add-Type -TypeDefinition $src
$h = [ImeSwitcher]::GetForegroundWindow()
$imc = [ImeSwitcher]::ImmGetContext($h)
if ($imc -ne [IntPtr]::Zero) {
  # 0 = IME_CMODE_ALPHANUMERIC（英文/字母模式）
  [void][ImeSwitcher]::ImmSetConversionStatus($imc, 0, 0)
  [void][ImeSwitcher]::ImmReleaseContext($h, $imc)
  Write-Output 'OK'
} else {
  Write-Output 'NO_IMC'
}`;

function forceEnglishIme() {
  if (process.platform !== 'win32') {
    return Promise.resolve({ ok: false, reason: 'not-windows' });
  }
  const encoded = Buffer.from(PS_SCRIPT, 'utf16le').toString('base64');
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: 5000 },
      (error, stdout) => {
        if (error) {
          resolve({ ok: false, reason: error.message });
          return;
        }
        const output = String(stdout || '').trim();
        resolve({ ok: output === 'OK', result: output });
      },
    );
  });
}

module.exports = { forceEnglishIme };