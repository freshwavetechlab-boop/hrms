import { readFileSync, writeFileSync } from 'node:fs'

// Each frontend can build from its own folder.
const read = url => readFileSync(url, 'utf8').replace(/\r\n/g, '\n')
const source = read(new URL('./EmployeeProfilePhoto.tsx', import.meta.url))
const generated = '// Generated from shared/EmployeeProfilePhoto.tsx; run node shared/sync-employee-profile-photo.mjs to update.\n' + source
const defaultPhoto = readFileSync(new URL('./default-profile-photo.png', import.meta.url))
for (const app of ['payroll-ui', 'ess-mss']) {
  const target = new URL(`../${app}/src/shared/EmployeeProfilePhoto.tsx`, import.meta.url)
  const photoTarget = new URL(`../${app}/src/shared/default-profile-photo.png`, import.meta.url)
  if (process.argv.includes('--check')) {
    if (read(target) !== generated) throw new Error(`${app}: EmployeeProfilePhoto is out of date.`)
    if (!readFileSync(photoTarget).equals(defaultPhoto)) throw new Error(`${app}: Default profile photo is out of date.`)
  } else {
    writeFileSync(target, generated)
    writeFileSync(photoTarget, defaultPhoto)
  }
}
