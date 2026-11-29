import { test } from 'node:test'
import assert from 'node:assert/strict'
import { noReplyMail } from '../server/connectors.mjs'

// Found on the live server, 29 Nov: Google's security alert got a drafted reply. A mail no one reads replies to is
// shown with no draft; a tap marks it done.
test('a mail from a no-reply address, or sent by a machine (Auto-Submitted), gets no drafted reply', () => {
  assert.equal(noReplyMail('Google <no-reply@accounts.google.com>'), true)
  assert.equal(noReplyMail('noreply@github.com'), true)
  assert.equal(noReplyMail('"Bank" <do-not-reply@bank.example>'), true)
  assert.equal(noReplyMail('MAILER-DAEMON@mail.example'), true)
  assert.equal(noReplyMail('alerts@shop.example', 'auto-generated'), true)
  assert.equal(noReplyMail('Sam Lee <sam@x.com>'), false)
  assert.equal(noReplyMail('Sam Lee <sam@x.com>', 'no'), false)
  assert.equal(noReplyMail('Noreen <noreen@x.com>'), false)
  assert.equal(noReplyMail(''), false)
})
