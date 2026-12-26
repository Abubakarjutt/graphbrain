import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'

/** What Electron and electron-builder put in every Info.plist, and this app never uses. */
const UNUSED = [
  'NSAppTransportSecurity.NSAllowsArbitraryLoads',
  'NSAudioCaptureUsageDescription',
  'NSBluetoothAlwaysUsageDescription',
  'NSBluetoothPeripheralUsageDescription',
  'NSCameraUsageDescription',
  'NSMicrophoneUsageDescription',
]

/** Runs before the fuses are set and the signature is renewed. */
export default function afterPack({ appOutDir, packager }) {
  const app = join(appOutDir, `${packager.appInfo.productFilename}.app`)
  const frameworks = join(app, 'Contents/Frameworks')
  const helpers = readdirSync(frameworks).filter((name) => name.endsWith('.app'))
  for (const bundle of [app, ...helpers.map((name) => join(frameworks, name))]) {
    const plist = join(bundle, 'Contents/Info.plist')
    const has = (key) => {
      try {
        execFileSync('plutil', ['-extract', key, 'raw', '-o', '-', plist], { stdio: 'ignore' })
        return true
      } catch {
        return false
      }
    }
    for (const key of UNUSED) if (has(key)) execFileSync('plutil', ['-remove', key, plist])
  }
}
