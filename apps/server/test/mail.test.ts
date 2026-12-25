import { afterAll, describe, expect, it } from 'vitest'
import { createMailer, invitationMessage } from '../src/mail'
import { addMember, testApp } from './helpers/app'
import { createOrg, createUser, mailUrl, smtpUrl, sql, uniqueEmail } from './helpers/db'

afterAll(() => sql.end())

const from = 'Graphbrain <invites@example.com>'

describe('invitationMessage', () => {
  it('keeps a company name on one line', () => {
    const { subject, text } = invitationMessage({
      to: 'a@example.com',
      orgName: 'Acme\r\nBcc: b@example.com',
      url: 'https://app.example.com/invite/t',
    })
    expect(subject).toBe('Join Acme Bcc: b@example.com on Graphbrain')
    expect(text.split('\n')[0]).toContain('Acme Bcc: b@example.com')
  })
})

describe('createMailer', () => {
  it('delivers an invitation that can be accepted', async () => {
    const t = testApp({ sendMail: createMailer(smtpUrl, from) })
    const { orgId } = await createOrg((await createUser(uniqueEmail())).id)
    const admin = await addMember(orgId, 'admin')
    const user = await createUser(uniqueEmail())
    const res = await t.call('POST', `/orgs/${orgId}/invitations`, admin.token, {
      email: user.email,
      role: 'member',
    })
    expect(res.status).toBe(201)

    const query = encodeURIComponent(`to:"${user.email}"`)
    const found = (await (await fetch(`${mailUrl}/api/v1/search?query=${query}`)).json()) as {
      messages: { ID: string }[]
    }
    expect(found.messages).toHaveLength(1)
    const mail = (await (await fetch(`${mailUrl}/api/v1/message/${found.messages[0]!.ID}`)).json()) as {
      From: { Address: string }
      Subject: string
      Text: string
    }
    expect(mail.From.Address).toBe('invites@example.com')
    expect(mail.Subject).toBe('Join Test company on Graphbrain')
    const token = /\/invite\/([\w-]+)/.exec(mail.Text)![1]!
    expect(await t.call('POST', `/invitations/${token}/accept`, user.token)).toEqual({
      status: 200,
      body: { orgId },
    })
  })
})
