/** Texts of the view of the WhatsApp channel. */
export const enChannels = {
  's.whatsapp': 'WhatsApp', 'i.whatsapp': 'Customers write from WhatsApp and are answered by the same assistant, under the same rules. It is off until two people have decided it.',
  's.whatsappChannel': 'Channel', 'h.whatsappChannel': 'The provider of WhatsApp brings what customers write to the address below, and signs it.',
  's.whatsappNumber': 'Whose number is it?', 'h.whatsappNumber': 'For a data request of somebody who wrote from WhatsApp. Give their number and use the answer as the customer of the request. There is an answer also for a number from which nobody ever wrote. Looking it up is recorded.',
  'a.setWhatsapp': 'Ask for the channel', 'h.setWhatsapp': 'A second person decides, who is responsible for privacy, and approves the words below. Only the places of secrets go in here, never a secret.',
  'a.whatsappOff': 'Turn it off now', 'h.whatsappOff': 'At once, without a second person. Nothing more is taken from WhatsApp or sent to it, and what was not answered yet stays unanswered. To turn it on again takes two people.',
  'l.isOn': 'Turned on', 'l.numberId': 'Id of the number', 'h.numberId': 'The id the provider gives the business number. It is not the number itself.',
  'l.webhook': 'Address for the provider, below your own', 'l.passes': 'What passes through the provider',
  'l.webhookWordRef': 'Where the word for the address lies', 'h.webhookWordRef': 'The word you chose and gave the provider, with which it asks whether the address is yours. A reference such as env:NAME, as the operator has arranged it for you.',
  'l.appSecretRef': 'Where the app secret lies', 'h.appSecretRef': 'The secret with which the provider signs what it brings.',
  'l.accessTokenRef': 'Where the access token lies', 'h.accessTokenRef': 'The token with which answers are sent.',
  'l.telephone': 'Telephone number', 'h.telephone': 'With the code of its country, in digits.',
} as const;
