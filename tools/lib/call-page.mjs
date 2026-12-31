/** The page from which somebody calls a demo tenant, without a telephone. What the platform says is shown as text and never as a part of the page. */

const WORDS = {
  en: {
    tag: 'lang="en"', title: 'A telephone call', other: 'العربية', call: 'Call', hangUp: 'Hang up', keys: 'Keys', press: 'Press', say: 'What you say', speak: 'Say it', certainty: 'How surely it is heard', sure: 'clearly', unsure: 'badly', unknown: 'the provider does not say how surely', silence: 'Say nothing', lose: 'Say something that gets lost', again: 'Bring the last request a second time',
    aloud: 'Read the answers aloud with a voice of this browser that stays on this machine', noVoice: 'This browser has no voice of its own for that language.', ended: 'The call has ended.', off: 'Nobody answers: this tenant takes no calls. Turn them on in its console with the values below: demo-admin asks for it, and demo-privacy decides.', repeated: 'It was brought again. The platform answered', failed: 'That did not work.', values: 'What the console asks for',
    made: 'What is made up', real: 'What is real', madeUp: ['The telephone line and its provider. Nothing is called, and nothing leaves this machine.', 'Hearing. You type what you say and choose how surely it is heard; no speech is recognised here. How well a provider understands people on a real line is not shown by this page.', 'The voice. The provider would speak with its own; here the text stands on the page, and your browser can read it.', 'Whether a sentence was heard to its end: a caller here cannot talk over one.'],
    isReal: ['The signed requests, the steps, the agreement at the beginning, the keys, the sign-in, the limits, and every answer: they come from the same platform as in the chat.'],
    chat: 'Speaking in the chat', about: 'In the chat of <a href="/demo-shop">demo-shop</a> there is a button “Talk”. The question before the first word, your microphone and the limits are real. The provider is not: it answers with a tone in place of a voice, and understands nothing of what you say. For more, an address and a key of a speech provider are needed.',
    to: 'Try: press 1 · what are your opening hours · where is my order DS-20417 · then press 9, sign in on <a href="/demo-shop">the page of demo-shop</a>, open the chat there, choose “I am on the telephone”, and key the digits in here · cancel order DS-20417 · yes, confirm · press 0 for a person, and answer as demo-desk in the console.',
  },
  ar: {
    tag: 'lang="ar" dir="rtl"', title: 'مكالمة هاتفية', other: 'English', call: 'اتصال', hangUp: 'إنهاء المكالمة', keys: 'المفاتيح', press: 'اضغط', say: 'ما تقوله', speak: 'قل ذلك', certainty: 'مدى وضوح ما يُسمع', sure: 'بوضوح', unsure: 'بشكل سيئ', unknown: 'المزوّد لا يذكر مدى الوضوح', silence: 'لا تقل شيئًا', lose: 'قل شيئًا يضيع في الطريق', again: 'إيصال آخر طلب مرة ثانية',
    aloud: 'اقرأ الإجابات بصوت من هذا المتصفح يبقى على هذا الجهاز', noVoice: 'ليس في هذا المتصفح صوت خاص به لهذه اللغة.', ended: 'انتهت المكالمة.', off: 'لا أحد يرد: هذا المستأجر لا يستقبل مكالمات. شغّلها من لوحته بالقيم أدناه: يطلبها demo-admin ويقررها demo-privacy.', repeated: 'وصل الطلب مرة ثانية. ردّت المنصة بالرمز', failed: 'لم ينجح ذلك.', values: 'ما تطلبه لوحة التحكم',
    made: 'ما هو مصطنع', real: 'ما هو حقيقي', madeUp: ['خط الهاتف ومزوّده. لا يُتصل بأحد ولا يغادر شيء هذا الجهاز.', 'السمع. تكتب ما تقوله وتختار مدى وضوحه، ولا يجري هنا أي تعرّف على الكلام. لا تُظهر هذه الصفحة مدى فهم المزوّد للناس على خط حقيقي.', 'الصوت. يتحدث المزوّد بصوته، أما هنا فالنص على الصفحة ويمكن لمتصفحك أن يقرأه.', 'هل سُمعت الجملة حتى نهايتها: لا يمكن للمتصل هنا أن يقاطعها.'],
    isReal: ['الطلبات الموقّعة والخطوات والموافقة في البداية والمفاتيح وتسجيل الدخول والحدود وكل إجابة: تأتي من المنصة نفسها كما في المحادثة.'],
    chat: 'التحدث في المحادثة', about: 'في محادثة <a href="/demo-shop?lang=ar"><bdi>demo-shop</bdi></a> زر «تحدث». السؤال قبل أول كلمة والميكروفون والحدود حقيقية. أما المزوّد فلا: يجيب بنغمة بدل الصوت ولا يفهم شيئًا مما تقوله. لأكثر من ذلك يلزم عنوان مزوّد للكلام ومفتاحه.',
    to: 'جرّب: اضغط 2 للعربية · ما هي ساعات العمل. ودون نموذج لغوي لا تُفهم طلبات العميل نفسه إلا بالإنجليزية: <bdi>where is my order DS-20417</bdi>. ثم اضغط 9 وسجّل الدخول في <a href="/demo-shop?lang=ar">صفحة <bdi>demo-shop</bdi></a>، وافتح المحادثة واختر «أنا على الهاتف»، وأدخل الأرقام هنا.',
  },
};

const STYLE = `body{font:1rem/1.5 system-ui,sans-serif;margin:0 auto;max-width:36rem;padding:1rem;color:#1b1b1b;background:#fff}
#talk{border:1px solid #767676;border-radius:.5rem;height:45vh;overflow-y:auto;padding:.75rem;background:#f3f1ec;margin:.75rem 0}
.one{max-width:85%;width:fit-content;margin:.4rem 0;padding:.5rem .75rem;border-radius:.6rem;background:#fff;white-space:pre-wrap;overflow-wrap:anywhere}
.mine{margin-inline-start:auto;background:#d7f0d9}
#pad{display:grid;grid-template-columns:repeat(3,3.5rem);gap:.4rem;direction:ltr;margin:.5rem 0}#pad button{padding:.6rem}
form,p{margin:.6rem 0}label{display:block;margin:.5rem 0}#words{width:100%;box-sizing:border-box}
button,input,select{font:inherit;min-height:1.75rem}#aloud{width:1.75rem;vertical-align:middle}#note{font-weight:600;min-height:1.5em}code{overflow-wrap:anywhere}`;

/** What runs in the browser. */
const SCRIPT = String.raw`(() => {
  const at = (id) => document.getElementById(id);
  const words = at('talk').dataset;
  let call;
  let busy = false;
  const line = (text, mine, lang) => {
    const one = Object.assign(document.createElement('div'), { className: mine ? 'one mine' : 'one', textContent: text, dir: 'auto' });
    if (lang) one.lang = lang;
    at('talk').append(one);
    at('talk').scrollTop = at('talk').scrollHeight;
  };
  const read = ({ text, language }) => {
    if (!at('aloud').checked || !window.speechSynthesis) return;
    // Some browsers have voices that send the text away. Those are not taken.
    const voice = speechSynthesis.getVoices().find((one) => one.localService && one.lang.slice(0, 2) === language.slice(0, 2));
    if (!voice) return void (at('note').textContent = words.novoice);
    speechSynthesis.speak(Object.assign(new SpeechSynthesisUtterance(text), { voice, lang: voice.lang }));
  };
  const draw = (state = { ended: true }) => {
    at('call').disabled = busy || !state.ended;
    for (const one of document.querySelectorAll('[data-in]')) one.disabled = busy || state.ended;
    at('say').disabled = busy || state.ended || !state.speaks;
  };
  let last;
  const act = async (what, mine) => {
    if (busy) return;
    busy = true;
    draw(last);
    at('note').textContent = '';
    if (mine) line(mine, true);
    if (window.speechSynthesis) speechSynthesis.cancel();
    try {
      const answer = await fetch(location.pathname, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ call, ...what }) });
      if (!answer.ok) throw new Error(String(answer.status));
      last = await answer.json();
      call = last.call;
      for (const one of last.said) { line(one.text, false, one.language); read(one); }
      if (last.again) at('note').textContent = words.repeated + ' ' + last.again + '.';
      else if (last.ended) at('note').textContent = what.do === 'dial' && last.said.length === 0 ? words.off : words.ended;
    } catch {
      at('note').textContent = words.failed;
    }
    busy = false;
    draw(last);
  };
  at('call').onclick = () => { at('talk').replaceChildren(); call = undefined; act({ do: 'dial' }); };
  for (const [id, what] of [['hangUp', 'hangUp'], ['silence', 'silence'], ['lose', 'lose'], ['again', 'again']]) at(id).onclick = () => act({ do: what }, what === 'again' || what === 'hangUp' ? undefined : '…');
  for (const key of at('pad').children) key.onclick = () => act({ do: 'press', keys: key.textContent }, key.textContent);
  at('keys').onsubmit = (event) => {
    event.preventDefault();
    const keys = at('digits').value.replace(/[^0-9*#]/g, '').slice(0, 20);
    if (keys !== '') { at('digits').value = ''; act({ do: 'press', keys }, keys); }
  };
  at('speech').onsubmit = (event) => {
    event.preventDefault();
    const text = at('words').value;
    if (text.trim() === '') return;
    at('words').value = '';
    const certainty = at('certainty').value;
    act({ do: 'say', text, ...(certainty === '' ? {} : { certainty: Number(certainty) }) }, text);
  };
  draw();
})()`;

/** @param {string} tenant @param {Readonly<Record<string, string>>} values what the console asks for: places, and no secret @param {boolean} speaks whether its chat has the voice @param {'en' | 'ar'} language */
export function callPage(tenant, values, speaks, language) {
  const words = WORDS[language];
  const list = /** @param {readonly string[]} items */ (items) => `<ul>${items.map((one) => `<li>${one}</li>`).join('')}</ul>`;
  const button = /** @param {'hangUp' | 'silence' | 'lose' | 'again'} id */ (id) => `<button type="button" id="${id}" data-in>${words[id]}</button>`;
  return `<!DOCTYPE html>
<html ${words.tag}>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${words.title} – ${tenant}</title><style>${STYLE}</style></head>
<body>
<h1>${words.title} – <bdi>${tenant}</bdi></h1>
<p><a href="?lang=${language === 'en' ? 'ar' : 'en'}">${words.other}</a></p>
<h2>${words.made}</h2>${list(words.madeUp)}
<h2>${words.real}</h2>${list(words.isReal)}
<p><button type="button" id="call">${words.call}</button> ${button('hangUp')}</p>
<div id="talk" role="log" aria-label="${words.title}" tabindex="0" data-off="${words.off}" data-ended="${words.ended}" data-repeated="${words.repeated}" data-failed="${words.failed}" data-novoice="${words.noVoice}"></div>
<p id="note" role="status"></p>
<form id="speech"><label>${words.say} <input id="words" dir="auto" autocomplete="off" data-in></label>
<label>${words.certainty} <select id="certainty"><option value="0.95">${words.sure}</option><option value="0.3">${words.unsure}</option><option value="">${words.unknown}</option></select></label>
<button id="say">${words.speak}</button> ${button('silence')} ${button('lose')}</form>
<div id="pad" role="group" aria-label="${words.keys}">${[...'123456789*0#'].map((key) => `<button type="button" data-in>${key}</button>`).join('')}</div>
<form id="keys"><label>${words.keys} <input id="digits" inputmode="numeric" dir="ltr" autocomplete="off" data-in></label><button data-in>${words.press}</button></form>
<p>${button('again')}</p>
<label><input type="checkbox" id="aloud"> ${words.aloud}</label>
<p>${words.to}</p>
${speaks ? `<h2>${words.chat}</h2><p>${words.about}</p>` : ''}
<details><summary>${words.values}</summary><ul>${Object.entries(values).map(([name, value]) => `<li>${name}: <code dir="ltr">${value}</code></li>`).join('')}</ul></details>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
