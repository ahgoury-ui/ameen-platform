/** @jsxRuntime automatic */
import { createRoot } from 'react-dom/client';
import { createApi } from './api.js';
import { App, LANGUAGES, type Language } from './App.js';

/** The language is all this page keeps in the browser. */
const KEPT = 'ameen-console-language';

/** `asked`: by the link that leads here, which knows what the page before it was read in. */
function languageOf(asked: string | null): Language {
  const wanted = [asked, window.localStorage.getItem(KEPT), ...navigator.languages.map((language) => language.split('-')[0])];
  return wanted.find((language): language is Language => typeof language === 'string' && Object.hasOwn(LANGUAGES, language)) ?? 'en';
}

const address = new URL(window.location.href);
const said = address.searchParams.get('sign-in');
const failed = said === 'failed' || said === 'stale' ? said : undefined;
if (address.search !== '') window.history.replaceState(null, '', `${address.pathname}${address.hash}`);
const root = document.getElementById('root');
if (root) {
  createRoot(root).render(
    <App
      api={createApi((input, init) => window.fetch(input, init))} initialLanguage={languageOf(address.searchParams.get('lang'))} hash={address.hash} failed={failed}
      onLanguage={(language) => {
        window.localStorage.setItem(KEPT, language);
        document.documentElement.lang = language;
        document.documentElement.dir = LANGUAGES[language].dir;
      }}
    />,
  );
}
