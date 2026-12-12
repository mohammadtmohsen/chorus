import i18next from 'i18next'
import en from '../renderer/src/i18n/en.json'

const instance = i18next.createInstance()
void instance.init({
  resources: {
    en: {
      translation: {
        ...en,
        passage: {
          noChat: 'This conversation is no longer available.',
          notAChat: 'Choose a conversation to pass a passage between chats.',
          sameChat: 'Choose a different conversation for this passage.',
          otherProject: 'A passage can only go to a chat in the same project.',
          notFromChat: 'The selected messages are no longer available in the source conversation.',
          tooLong: 'A passage can contain up to 20,000 characters.',
          budget: 'A message can include up to 10 passages and 40,000 passage characters.',
          conflict: 'This passage was already passed with different details.',
        },
      },
    },
  },
  lng: 'en',
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
})

export const mainT = instance.t.bind(instance)
