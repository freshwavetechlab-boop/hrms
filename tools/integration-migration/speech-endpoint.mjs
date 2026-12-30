// Read only a service-level setting, never a portal request or room payload.
export function speechEndpoint(value = process.env.FREVMEET_SPEECH_BASE_URL) {
  if (!value || !/^https:\/\//i.test(value) || /[\s\\?#]/.test(value)) throw Error('Set FREVMEET_SPEECH_BASE_URL to the private HTTPS speech service.')
  const url = new URL(value)
  if (url.username || url.password || url.protocol !== 'https:') throw Error('Invalid speech endpoint.')
  return url.href.replace(/\/+$/, '') + '/'
}
