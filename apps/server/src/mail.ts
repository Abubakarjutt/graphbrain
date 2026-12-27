import { createTransport } from 'nodemailer'

export type InvitationMail = { to: string; orgName: string; url: string }
export type Mail = { to: string; subject: string; text: string }
export type SendMail = (mail: Mail) => Promise<void>

/**
 * A name or title someone typed, made safe for a mail: on one line, and without the control
 * and direction characters that could disguise the rest of it.
 */
export function plainLine(value: string, fallback: string): string {
  return value.replace(/\s+/g, ' ').replace(/[\p{Cc}\p{Bidi_Control}]/gu, '').trim() || fallback
}

export function invitationMessage({ to, orgName, url }: InvitationMail): Mail {
  const company = plainLine(orgName, 'a company')
  return {
    to,
    subject: `Join ${company} on Graphbrain`,
    text: [
      `You are invited to join ${company} on Graphbrain.`,
      '',
      `Accept the invitation: ${url}`,
      '',
      'The link works for 7 days and only for this email address.',
      'If you did not expect this, you can ignore it.',
      '',
    ].join('\n'),
  }
}

export function createMailer(smtpUrl: string, from: string): SendMail {
  // The defaults wait minutes for a server that does not answer.
  const transport = createTransport({
    url: smtpUrl,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  })
  return async (mail) => {
    // As an object, so that nothing in the address is read as a list or a display name.
    await transport.sendMail({ from, ...mail, to: { name: '', address: mail.to } })
  }
}
