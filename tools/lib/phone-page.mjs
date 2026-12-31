/** The page with a telephone that writes to a demo tenant by WhatsApp, without WhatsApp. What the platform sends is shown as text and never as a part of the page. */

const WORDS = {
  en: {
    tag: 'lang="en"', title: 'A telephone', about: 'What you write here reaches the assistant as a message from WhatsApp would. No account, and nothing leaves this machine.', number: 'Written from the number', write: 'Your message', send: 'Send', again: 'Bring the last message a second time',
    fault: 'The next answer of the platform', faults: { '': 'arrives', busy: 'is refused at first: too many at once', lose: 'arrives, and the platform is not told so' },
    off: 'Nothing was taken: the channel is off for this tenant. Turn it on in its console with the values below: demo-admin asks for it, and demo-privacy decides.', refused: 'Not taken. Status', values: 'What the console asks for', choose: 'Choose', to: 'Try: What are your opening hours? · Where is my order DS-20417? · Cancel order DS-20417 · I want to talk to a person. The answer to a request of a customer\'s own is a link to sign in: be cust-1 there, and type the digits here.', other: 'العربية',
  },
  ar: {
    tag: 'lang="ar" dir="rtl"', title: 'هاتف', about: 'ما تكتبه هنا يصل إلى المساعد كما تصل رسالة من واتساب. دون حساب، ولا يغادر شيء هذا الجهاز.', number: 'الرقم المرسِل', write: 'رسالتك', send: 'إرسال', again: 'إيصال آخر رسالة مرة ثانية',
    fault: 'الإجابة التالية من المنصة', faults: { '': 'تصل', busy: 'تُرفض أولًا: العدد كبير في وقت واحد', lose: 'تصل ولا تُبلَّغ المنصة بذلك' },
    off: 'لم يُؤخذ شيء: القناة متوقفة لهذا المستأجر. شغّلها من لوحته بالقيم أدناه: يطلبها demo-admin ويقررها demo-privacy.', refused: 'لم تُؤخذ. الحالة', values: 'ما تطلبه لوحة التحكم', choose: 'اختر', to: 'جرّب: ما هي ساعات العمل؟ · أريد التحدث إلى موظف. ودون نموذج لغوي لا تُفهم طلبات العميل نفسه إلا بالإنجليزية: where is my order DS-20417 · cancel order DS-20417. وتكون الإجابة عن طلب يخص العميل رابطًا للدخول: اختر cust-1 هناك واكتب الأرقام هنا.', other: 'English',
  },
};

const STYLE = `body{font:1rem/1.5 system-ui,sans-serif;margin:0 auto;max-width:34rem;padding:1rem;color:#1b1b1b;background:#fff}
#talk{border:1px solid #767676;border-radius:.5rem;height:55vh;overflow-y:auto;padding:.75rem;background:#f3f1ec}
.one{max-width:85%;width:fit-content;margin:.4rem 0;padding:.5rem .75rem;border-radius:.6rem;background:#fff;white-space:pre-wrap;overflow-wrap:anywhere}
.mine{margin-inline-start:auto;background:#d7f0d9}
.one button,.one a{display:block;width:100%;box-sizing:border-box;margin-top:.4rem;padding:.5rem;font:inherit;text-align:start}
.one small{display:block;color:#4a4a4a}
form{display:flex;gap:.5rem;margin:.75rem 0}textarea{flex:1;font:inherit}label{display:block;margin:.5rem 0}
button,input,select{font:inherit}#note{font-weight:600;min-height:1.5em}code{overflow-wrap:anywhere}`;

/** What runs in the browser. tools/browser/whatsapp.browser.ts drives it. */
const SCRIPT = String.raw`(() => {
  const at = (id) => (document.getElementById(id));
  const { off, refused } = at('talk').dataset;
  let shown = '';
  const make = (name, text, kind = '') => Object.assign(document.createElement(name), { textContent: text, className: kind, dir: 'auto' });
  const act = async (act) => {
    const answer = await fetch(location.pathname, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ number: at('number').value, fault: at('fault').value, ...act }) });
    const { status = answer.status } = await answer.json();
    at('note').textContent = status === 200 ? '' : status === 404 ? off : refused + ' ' + status;
    at('fault').value = '';
    await look();
    return status === 200;
  };
  const bubble = (item) => {
    const box = make('div', '', item.mine ? 'one mine' : 'one');
    box.append(make('span', item.text));
    for (const choice of item.choices ?? []) {
      const button = make('button', choice.title);
      if (choice.description) button.append(make('small', choice.description));
      button.onclick = () => act({ message: item.id, choice: choice.id });
      box.append(button);
    }
    // Only an address of the web is opened, whatever was sent.
    if (/^https?:/.test(item.url ?? '')) box.append(Object.assign(make('a', item.label), { href: item.url, target: '_blank', rel: 'noopener noreferrer' }));
    return box;
  };
  const look = async () => {
    const text = await (await fetch(location.pathname + '/messages?number=' + encodeURIComponent(at('number').value))).text();
    if (text === shown) return;
    shown = text;
    at('talk').replaceChildren(...(JSON.parse(text).items ?? []).map(bubble));
    at('talk').scrollTop = at('talk').scrollHeight;
  };
  at('form').onsubmit = async (event) => {
    event.preventDefault();
    const say = at('write').value;
    if (say.trim() === '') return;
    // The field is free at once for the next message. What was not taken comes back, unless something else is there by then.
    at('write').value = '';
    if (!(await act({ say })) && at('write').value === '') at('write').value = say;
  };
  at('write').onkeydown = (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    at('form').requestSubmit();
  };
  at('again').onclick = () => act({ again: true });
  const round = () => look().catch(() => undefined).finally(() => setTimeout(round, 700));
  round();
})()`;

/** @param {string} tenant @param {Readonly<Record<string, string>>} values what the console asks for: places, and no secret @param {'en' | 'ar'} language */
export function phonePage(tenant, values, language) {
  const words = WORDS[language];
  const option = /** @param {[string, string]} one */ ([value, text]) => `<option value="${value}">${text}</option>`;
  return `<!DOCTYPE html>
<html ${words.tag}>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${words.title} – ${tenant}</title><style>${STYLE}</style></head>
<body>
<h1>${words.title} – <bdi>${tenant}</bdi></h1>
<p>${words.about} <a href="?lang=${language === 'en' ? 'ar' : 'en'}">${words.other}</a></p>
<label>${words.number} <input id="number" inputmode="numeric" pattern="[0-9]{5,15}" value="15550001001" dir="ltr"></label>
<div id="talk" role="log" aria-label="${words.title}" tabindex="0" data-off="${words.off}" data-refused="${words.refused}"></div>
<p id="note" role="status"></p>
<form id="form"><textarea id="write" rows="2" dir="auto" aria-label="${words.write}"></textarea><button>${words.send}</button></form>
<p><button id="again">${words.again}</button></p>
<label>${words.fault} <select id="fault">${Object.entries(words.faults).map(option).join('')}</select></label>
<p>${words.to}</p>
<details><summary>${words.values}</summary><ul>${Object.entries(values).map(([name, value]) => `<li>${name}: <code dir="ltr">${value}</code></li>`).join('')}</ul></details>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
