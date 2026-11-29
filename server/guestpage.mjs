// Guest stay page: opens from a private link, no app install and no login.
// Plain HTML and JS so it loads fast on a weak connection.
export const guestPageHtml = () => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Your stay</title>
<style>
:root{--bg:#f6f5f1;--s:#fff;--ink:#1c2420;--m:#5b6760;--l:#d9d6cc;--b:#0f4c3a}
@media(prefers-color-scheme:dark){:root{--bg:#101512;--s:#1a211d;--ink:#eef1ee;--m:#a2afa7;--l:#2f3a34;--b:#3fa57c}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.45 system-ui,sans-serif}
main{max-width:520px;margin:0 auto;padding:16px 16px 40px}h1{font-size:1.3rem;margin:8px 0}
.card{background:var(--s);border:1px solid var(--l);border-radius:12px;padding:12px;margin:12px 0}.m{color:var(--m)}
button{min-height:48px;padding:0 16px;border-radius:10px;border:0;background:var(--b);color:#fff;font:inherit;font-weight:600;cursor:pointer}
button:disabled{opacity:.5}input{min-height:48px;padding:0 12px;border:1px solid var(--l);border-radius:10px;background:var(--s);color:var(--ink);font:inherit;width:100%}
#log{display:flex;flex-direction:column;gap:8px;max-height:45vh;overflow:auto}.msg{padding:8px 12px;border-radius:12px;max-width:85%;white-space:pre-wrap;word-wrap:break-word}
.in{align-self:flex-end;background:var(--b);color:#fff}.out{align-self:flex-start;background:var(--s);border:1px solid var(--l)}
form{display:flex;gap:8px;margin-top:10px}.err{color:#a3342a}
</style></head><body><main>
<h1 id="hotel">Your stay</h1>
<div class="card" id="stay">Loading…</div>
<div class="card" id="payBox" hidden><div>Balance due: <strong id="bal"></strong></div><button id="pay" style="margin-top:8px">Pay online</button><div id="payErr" class="err" role="alert"></div></div>
<div class="card"><strong>Message the hotel</strong><div id="log" aria-live="polite" style="margin-top:8px"></div>
<form id="f"><input id="t" maxlength="1000" placeholder="Type a message" aria-label="Message" autocomplete="off"><button>Send</button></form><div id="chatErr" class="err" role="alert"></div></div>
</main><script>
const token=location.pathname.split('/').pop();const $=id=>document.getElementById(id);
const naira=k=>'₦'+Math.round(k/100).toLocaleString('en-NG');
async function load(){try{const r=await fetch('/api/guest/'+token);if(!r.ok){$('stay').textContent='This link is not valid. Please ask the hotel for a new one.';return}
const d=await r.json();$('hotel').textContent=d.hotel;document.title=d.hotel;
$('stay').innerHTML='<div><strong></strong></div><div class="m"></div>';
$('stay').children[0].firstChild.textContent='Welcome, '+d.name;
$('stay').children[1].textContent='Room '+d.room+' · '+d.checkIn+' to '+d.checkOut;
$('payBox').hidden=!(d.balance>0&&d.canPay);$('bal').textContent=naira(d.balance);
const log=$('log');const stick=log.scrollTop+log.clientHeight>=log.scrollHeight-20;log.textContent='';
for(const m of d.messages){const e=document.createElement('div');e.className='msg '+(m.direction==='in'?'in':'out');e.textContent=m.body;log.appendChild(e)}
if(stick)log.scrollTop=log.scrollHeight}catch{$('chatErr').textContent='No connection. Messages will show when you are back online.'}}
$('f').onsubmit=async e=>{e.preventDefault();const body=$('t').value.trim();if(!body)return;$('t').value='';$('chatErr').textContent='';
try{const r=await fetch('/api/guest/'+token+'/message',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({body})});
if(!r.ok)throw 0;await load()}catch{$('t').value=body;$('chatErr').textContent='Could not send. Check your connection and try again.'}};
$('pay').onclick=async()=>{$('pay').disabled=true;$('payErr').textContent='';try{const r=await fetch('/api/guest/'+token+'/pay',{method:'POST'});const d=await r.json();if(!r.ok||!d.url)throw 0;location.href=d.url}catch{$('payErr').textContent='Could not start payment. Please pay at the front desk.';$('pay').disabled=false}};
load();setInterval(()=>document.visibilityState==='visible'&&load(),10000);
</script></body></html>`;
