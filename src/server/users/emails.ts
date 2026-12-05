import type { EmailMessage } from '@/lib/email';

/**
 * Plain, clear emails: a short HTML version (inline styles only, which every mail app supports)
 * and a text version. Every value is escaped.
 */
export const PLATFORM_NAME = 'Jesus on the Rooftop';

const escape = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

const when = (d: Date) =>
  d.toLocaleString('en-GB', {
    dateStyle: 'long',
    timeStyle: 'short',
    timeZone: 'UTC',
  }) + ' UTC';

function layout(opts: {
  heading: string;
  paragraphs: string[];
  button: string;
  link: string;
  footer: string;
}) {
  const p = (t: string) =>
    `<p style="margin:0 0 16px;font-size:16px;line-height:1.5;color:#1f2933">${t}</p>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escape(opts.heading)}</title></head>
<body style="margin:0;padding:24px;background:#f4f5f7;font-family:Arial,Helvetica,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:8px;padding:32px">
<tr><td>
<p style="margin:0 0 24px;font-size:14px;font-weight:bold;color:#52606d">${escape(PLATFORM_NAME)}</p>
<h1 style="margin:0 0 16px;font-size:22px;color:#1f2933">${escape(opts.heading)}</h1>
${opts.paragraphs.map(p).join('\n')}
<p style="margin:24px 0"><a href="${escape(opts.link)}" style="display:inline-block;background:#1f4e8c;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:6px;font-size:16px">${escape(opts.button)}</a></p>
<p style="margin:0 0 16px;font-size:13px;line-height:1.5;color:#52606d">If the button doesn't work, copy this link into your browser:<br><span style="word-break:break-all">${escape(opts.link)}</span></p>
<p style="margin:24px 0 0;font-size:13px;line-height:1.5;color:#52606d">${opts.footer}</p>
</td></tr></table>
</td></tr></table>
</body></html>`;
}

export function inviteEmail(opts: {
  to: string;
  name: string;
  invitedBy: string;
  roles: string[];
  link: string;
  expiresAt: Date;
}): EmailMessage {
  const subject = `You're invited to the ${PLATFORM_NAME} admin`;
  const roles = opts.roles.join(', ');
  const html = layout({
    heading: `Hello ${opts.name}`,
    paragraphs: [
      `${escape(opts.invitedBy)} has invited you to help run ${escape(PLATFORM_NAME)} as: <strong>${escape(roles)}</strong>.`,
      `Choose a password, then set up an authenticator app (such as Google Authenticator or Microsoft Authenticator) on your phone. You'll need it every time you sign in.`,
      `This invitation works once and expires on ${escape(when(opts.expiresAt))}.`,
    ],
    button: 'Accept the invitation',
    link: opts.link,
    footer: `If you weren't expecting this, you can ignore this email; nothing happens unless the link is used.`,
  });
  const text = [
    `Hello ${opts.name},`,
    ``,
    `${opts.invitedBy} has invited you to help run ${PLATFORM_NAME} as: ${roles}.`,
    `Choose a password, then set up an authenticator app on your phone. You'll need it every time you sign in.`,
    ``,
    `Accept the invitation: ${opts.link}`,
    ``,
    `This invitation works once and expires on ${when(opts.expiresAt)}.`,
    `If you weren't expecting this, you can ignore this email.`,
  ].join('\n');
  return { to: opts.to, subject, html, text };
}

export function resetEmail(opts: {
  to: string;
  name: string;
  link: string;
  expiresAt: Date;
}): EmailMessage {
  const subject = `Reset your ${PLATFORM_NAME} admin password`;
  const html = layout({
    heading: `Hello ${opts.name}`,
    paragraphs: [
      `Someone (hopefully you) asked to reset the password of your ${escape(PLATFORM_NAME)} admin account.`,
      `The link works once and expires on ${escape(when(opts.expiresAt))}. Signing in will still need your authenticator app.`,
    ],
    button: 'Choose a new password',
    link: opts.link,
    footer: `If you didn't ask for this, ignore this email; your password stays the same.`,
  });
  const text = [
    `Hello ${opts.name},`,
    ``,
    `Someone (hopefully you) asked to reset the password of your ${PLATFORM_NAME} admin account.`,
    ``,
    `Choose a new password: ${opts.link}`,
    ``,
    `The link works once and expires on ${when(opts.expiresAt)}. Signing in will still need your authenticator app.`,
    `If you didn't ask for this, ignore this email; your password stays the same.`,
  ].join('\n');
  return { to: opts.to, subject, html, text };
}
