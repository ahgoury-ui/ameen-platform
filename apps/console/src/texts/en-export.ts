/** Texts of the view of the export of security events. */
export const enExport = {
  's.securityExport': 'Security events', 'i.securityExport': 'Sign-ins, use of privileges, emergency grants, blocked attacks and changes of keys and access, sent to your own security monitoring (SIEM) as they are recorded.',
  's.exportDelivery': 'Export', 'h.exportDelivery': 'Nothing is lost while your system does not answer: the events stay in the record of this tenant and are sent when it answers again. People are named by a code, never by name.',
  'a.setExport': 'Set the export', 'h.setExport': 'A second person decides. The export begins with the event that it was set.',
  'a.exportOff': 'Switch the export off', 'h.exportOff': 'A second person decides. What was recorded until then is still sent, for a day at most if the receiver does not answer, and last of all that the export was switched off.',
  'l.sendTo': 'Address', 'h.sendTo': 'An https address that takes events as lines of JSON. No name, password or query in it.',
  'l.credentialRef': 'Where the secret lies', 'h.exportSecret': 'A reference such as env:NAME, as the operator has arranged it for you. Never the secret itself.',
  'l.authScheme': 'Word before the secret', 'h.authScheme': 'What your system expects in the Authorization header, such as Bearer or Splunk.',
  'l.deliveredAt': 'Last delivery', 'l.deliveredThrough': 'Delivered up to record', 'l.failingSince': 'Failing since', 'l.exportFailure': 'Why it failed', 'l.nextTry': 'Next try',
  'v.off': 'off', 'v.delivering': 'delivering', 'v.failing': 'failing',
} as const;
