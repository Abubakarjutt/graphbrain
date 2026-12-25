import { createTransport } from 'nodemailer'

export type InvitationMail = { to: string; orgName: string; url: string }
export type SendMail = (mail: InvitationMail) => Promise<void>

export function invitationMessage({ to, orgName, url }: InvitationMail) {
  const company = orgName.replace(/\s+/g, ' ')
  return {
    to: { name: '', address: to },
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
    await transport.sendMail({ from, ...invitationMessage(mail) })
  }
}
