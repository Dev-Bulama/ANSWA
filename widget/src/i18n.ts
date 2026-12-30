/** Widget UI strings. The assistant itself replies in the visitor's language. */
export type Strings = typeof en;

const en = {
  placeholder: 'Type your message…',
  send: 'Send',
  open: 'Open chat',
  close: 'Close chat',
  menu: 'More options',
  attach: 'Attach a file',
  remove: 'Remove',
  voice: 'Record a voice note',
  stopVoice: 'Stop recording',
  listening: 'Listening… tap to stop',
  micBlocked: 'Allow the microphone to send a voice note.',
  deleteVoice: 'Delete recording',
  pauseVoice: 'Pause',
  resumeVoice: 'Continue recording',
  sendVoice: 'Send voice note',
  play: 'Play voice note',
  online: 'Online',
  offline: 'Away right now',
  human: 'Talk to a person',
  whatsapp: 'Continue on WhatsApp',
  call: 'Call us',
  transcript: 'Email me this chat',
  rate: 'Rate this chat',
  soundOn: 'Sound on',
  soundOff: 'Sound off',
  emailLabel: 'Your email',
  sendTranscript: 'Send transcript',
  transcriptSent: 'Sent! Check your inbox.',
  rateTitle: 'How did we do?',
  rateThanks: 'Thank you for your feedback!',
  commentLabel: 'Anything we could do better? (optional)',
  submit: 'Submit',
  cancel: 'Cancel',
  preTitle: 'Before we start',
  preIntro: 'Tell us how to reach you in case we get disconnected.',
  name: 'Name',
  email: 'Email',
  phone: 'Phone',
  start: 'Start chat',
  skip: 'Skip',
  required: 'Please fill this in',
  error: 'Sorry, I couldn’t reply to that just now. Please send it again in a moment.',
  retry: 'Retry',
  uploading: 'Uploading…',
  poweredBy: 'Powered by',
  sources: 'Sources',
  agentJoined: 'A team member will reply here',
  newMessage: 'New message',
  typing: 'is typing…',
};

const fr: Partial<Strings> = {
  placeholder: 'Écrivez votre message…',
  send: 'Envoyer',
  open: 'Ouvrir le chat',
  close: 'Fermer le chat',
  online: 'En ligne',
  offline: 'Absent pour le moment',
  human: 'Parler à une personne',
  whatsapp: 'Continuer sur WhatsApp',
  call: 'Nous appeler',
  transcript: 'M’envoyer cette conversation',
  rate: 'Évaluer cette conversation',
  rateTitle: 'Comment s’est passé l’échange ?',
  rateThanks: 'Merci pour votre avis !',
  submit: 'Envoyer',
  cancel: 'Annuler',
  preTitle: 'Avant de commencer',
  name: 'Nom',
  phone: 'Téléphone',
  start: 'Démarrer',
  skip: 'Passer',
  error: 'Une erreur est survenue. Réessayez.',
  poweredBy: 'Propulsé par',
};

const pcm: Partial<Strings> = {
  placeholder: 'Type your message here…',
  human: 'Make I talk to person',
  offline: 'We no dey online now',
  whatsapp: 'Continue for WhatsApp',
  rateTitle: 'How we take do?',
  rateThanks: 'Thank you well well!',
};

const yo: Partial<Strings> = {
  placeholder: 'Kọ ọ̀rọ̀ rẹ…',
  send: 'Fi ránṣẹ́',
  human: 'Bá ènìyàn sọ̀rọ̀',
  online: 'Wà lórí ayélujára',
  rateThanks: 'O ṣé gan-an!',
};

const ha: Partial<Strings> = {
  placeholder: 'Rubuta saƙonka…',
  send: 'Aika',
  human: 'Yi magana da mutum',
  rateThanks: 'Na gode sosai!',
};

const ig: Partial<Strings> = {
  placeholder: 'Dee ozi gị…',
  send: 'Zipu',
  human: 'Gwa mmadụ okwu',
  rateThanks: 'Daalụ nke ukwuu!',
};

const es: Partial<Strings> = {
  placeholder: 'Escribe tu mensaje…',
  send: 'Enviar',
  open: 'Abrir chat',
  close: 'Cerrar chat',
  online: 'En línea',
  offline: 'Ausentes ahora',
  human: 'Hablar con una persona',
  whatsapp: 'Seguir en WhatsApp',
  call: 'Llámanos',
  transcript: 'Enviarme esta conversación',
  rate: 'Calificar este chat',
  rateTitle: '¿Cómo lo hicimos?',
  rateThanks: '¡Gracias por tu opinión!',
  submit: 'Enviar',
  cancel: 'Cancelar',
  preTitle: 'Antes de empezar',
  name: 'Nombre',
  phone: 'Teléfono',
  start: 'Empezar',
  skip: 'Omitir',
  error: 'Algo salió mal. Inténtalo de nuevo.',
  poweredBy: 'Con tecnología de',
};

const ALL: Record<string, Partial<Strings>> = { en, fr, pcm, yo, ha, ig, es };

export function strings(lang: string): Strings {
  const code = lang === 'auto' ? (navigator.language || 'en').slice(0, 2).toLowerCase() : lang;
  return { ...en, ...(ALL[code] ?? {}) };
}
