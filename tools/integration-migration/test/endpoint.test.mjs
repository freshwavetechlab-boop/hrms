import assert from 'node:assert/strict'
import test from 'node:test'
import { speechEndpoint } from '../speech-endpoint.mjs'

test('speech service retains a custom path and rejects insecure or ambiguous URLs', () => {
  for (const suffix of ['', '/', '//'])
    assert.equal(speechEndpoint('https://new.example:4433/services/voice' + suffix), 'https://new.example:4433/services/voice/')
  for (const value of ['', 'http://new.example', 'https://user@new.example', 'https://host/?token=bad', 'https://host/#fragment'])
    assert.throws(() => speechEndpoint(value))
})
