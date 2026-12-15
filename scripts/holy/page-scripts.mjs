// Code that runs inside the TV's pages. Kept as plain functions so tests can
// run them against a fake DOM; the bridge sends their source text.

// Holy's curtain: covers the site while the player is found and started. It is
// drawn in the bridge's isolated world, never takes clicks (pointer-events:none)
// and uses no innerHTML (Trusted Types on some players).
import {homeAddressMatches} from './home-address.mjs';

export function holyCurtain(data, matches=homeAddressMatches) {
  if (window.top !== window || window.__holyCurtain || data.homes?.some(home => matches(location.href,home))) return;
  let host = null, message = null;
  const draw = () => {
    if (host || !document.documentElement) return !!host;
    host = document.createElement('holy-curtain');
    host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none;display:block;transition:opacity .45s ease';
    const root = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = `.c{position:absolute;inset:0;background:#000 center/cover no-repeat;font-family:system-ui,"LG Smart UI",Arial,sans-serif;color:#fff}
      .v{position:absolute;inset:0;background:linear-gradient(90deg,rgba(0,0,0,.92) 0%,rgba(0,0,0,.65) 45%,rgba(0,0,0,.25) 100%),linear-gradient(0deg,#000 0%,transparent 45%)}
      .t{position:absolute;left:120px;bottom:170px;max-width:1100px}
      .b{font-size:26px;font-weight:800;letter-spacing:6px;color:#e50914;margin-bottom:22px}
      h1{font-size:76px;line-height:1.02;margin:0 0 14px;font-weight:800;letter-spacing:-1px;text-shadow:0 6px 30px rgba(0,0,0,.6)}
      p{font-size:30px;margin:0;color:#d6d6d6}
      .s{display:flex;align-items:center;gap:22px;margin-top:44px;font-size:28px;color:#fff}
      .r{width:46px;height:46px;border-radius:50%;border:5px solid rgba(255,255,255,.25);border-top-color:#e50914;animation:spin .9s linear infinite}
      @keyframes spin{to{transform:rotate(360deg)}}`;
    const card = document.createElement('div'); card.className = 'c';
    if (data.backdrop) card.style.backgroundImage = `url("${String(data.backdrop).replace(/["\\]/g, '')}")`;
    const veil = document.createElement('div'); veil.className = 'v';
    const text = document.createElement('div'); text.className = 't';
    const brand = document.createElement('div'); brand.className = 'b'; brand.textContent = 'HOLY';
    const title = document.createElement('h1'); title.textContent = data.title || '';
    const subtitle = document.createElement('p'); subtitle.textContent = data.subtitle || '';
    const status = document.createElement('div'); status.className = 's';
    const ring = document.createElement('div'); ring.className = 'r';
    message = document.createElement('span'); message.textContent = data.message || 'Preparando el vídeo…';
    status.append(ring, message); text.append(brand, title, subtitle, status);
    card.append(veil, text);
    // A strict CSP (pixeldrain's files) refuses <style>; a constructed sheet is allowed.
    try { const sheet = new CSSStyleSheet(); sheet.replaceSync(style.textContent); root.adoptedStyleSheets = [sheet]; root.append(card); } catch { root.append(style, card); }
    document.documentElement.append(host);
    return true;
  };
  if (!draw()) {
    const observer = new MutationObserver(() => { if (draw()) observer.disconnect(); });
    observer.observe(document, { childList: true });
  }
  Object.defineProperty(window, '__holyCurtain', { value: {
    say(text) { if (message) message.textContent = text; },
    hide() { if (!host) return; host.style.opacity = '0'; const node = host; setTimeout(() => node.remove(), 500); }
  } });
}

// Back on the remote returns to Holy from any frame of a player page, even when
// focus sits inside the player's iframe. Runs in the bridge's isolated world.
// Each Mac connection stamps the page (data-holy-bridge="<its world>|<time>", visible to
// every world): only the handler of the live connection asks the Mac; handlers left by
// an older connection step aside; with no live connection at all, the first handler
// takes the page to Holy's home itself. Back never does nothing.
// A player iframe may not navigate the top page (cross-origin Location, sandbox), so
// it asks the top page's own handler to leave and also tries directly.
export function holyRemote(homes = [], home = '', world = '', matches=homeAddressMatches) {
  // Holy's own home handles its keys itself.
  if (window.__holyRemote || homes.some(entry => matches(location.href,entry))) return;
  Object.defineProperty(window, '__holyRemote', { value: true });
  let exitTimer = null, pendingBack = false, returning = null;
  const showReturning = () => {
    if (window.top !== window) {
      try { window.top.postMessage({holyReturning:home}, '*'); } catch {}
      return;
    }
    if (returning || !document.documentElement || typeof document.createElement !== 'function') return;
    returning = document.createElement('holy-returning');
    returning.style.cssText = 'position:fixed;inset:0;z-index:2147483647;display:block;pointer-events:none';
    const root = returning.attachShadow({mode:'closed'});
    const style = document.createElement('style');
    style.textContent = '.w{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;gap:24px;background:#101013;color:#fff;font:500 32px system-ui,Arial,sans-serif}.r{width:42px;height:42px;border:4px solid #ffffff30;border-top-color:#e50914;border-radius:50%;animation:holy-return-spin .8s linear infinite}@keyframes holy-return-spin{to{transform:rotate(360deg)}}@media(prefers-reduced-motion:reduce){.r{animation:none}}';
    const wrap = document.createElement('div'); wrap.className = 'w'; wrap.setAttribute('role','status');
    const ring = document.createElement('span'); ring.className = 'r'; ring.setAttribute('aria-hidden','true');
    const label = document.createElement('span'); label.textContent = 'Volviendo al inicio…';
    wrap.append(ring,label); try { const sheet = new CSSStyleSheet(); sheet.replaceSync(style.textContent); root.adoptedStyleSheets = [sheet]; root.append(wrap); } catch { root.append(style, wrap); } document.documentElement.append(returning);
  };
  const handled = (keepFeedback=false) => { clearTimeout(exitTimer); exitTimer = null; pendingBack = keepFeedback; if(!keepFeedback){returning?.remove();returning=null;} };
  Object.defineProperty(window, '__holyBackHandled', {value:handled});
  const leave = () => {
    if (!home) return;
    clearTimeout(exitTimer); exitTimer = null;
    if (window.__holyLeaving || homes.some(entry => matches(location.href,entry))) return;
    window.__holyLeaving = true;
    if (window.top !== window) try { window.top.postMessage({ holyHome: home }, '*'); } catch { /* Try directly below. */ }
    try { window.top.location.href = home; } catch { /* The top page leaves on the message. */ }
  };
  addEventListener('message', event => {
    const [owner, at] = String(document.documentElement?.dataset.holyBridge || '').split('|');
    if (Date.now() - Number(at || 0) < 6000 && owner !== world) return;
    if (window.top === window && event.data?.holyReturning === home) { showReturning(); return; }
    if (window.top === window && event.data?.holySearch === home && !window.__holyLeaving) {
      const target = new URL(home); target.hash = 'search=voice';
      window.__holyLeaving = true; location.href = target.href; return;
    }
    if (window.top !== window || event.data?.holyHome !== home || window.__holyLeaving) return;
    window.__holyLeaving = true;
    location.href = home;
  });
  addEventListener('keydown', event => {
    const root = document.documentElement;
    // While Holy's end card is up, OK and the arrows belong to it (not to the player). The pause
    // panel («menu») only takes ↑ until the owner enters it.
    const flag = root?.dataset.holyCard;
    if (event.keyCode === 406 && home) {
      const [owner, at] = String(root?.dataset.holyBridge || '').split('|');
      const live = Date.now() - Number(at || 0) < 6000;
      if (live && owner !== world) return;
      event.preventDefault(); event.stopImmediatePropagation();
      if (event.repeat) return;
      if (live && typeof window.__lgLabCommand === 'function') {
        try { window.__lgLabCommand(JSON.stringify({action:'voice-search'})); return; } catch { /* Use own home below. */ }
      }
      const target = new URL(home); target.hash = 'search=voice';
      try { window.top.location.href = target.href; }
      catch { try { window.top.postMessage({holySearch:home}, '*'); } catch { location.href = target.href; } }
      return;
    }
    const card = (flag === '1' && [13, 37, 38, 39, 40].includes(event.keyCode)) || (flag === 'menu' && event.keyCode === 38);
    if (event.keyCode !== 461 && event.keyCode !== 27 && !card) return;
    const [owner, at] = String(root?.dataset.holyBridge || '').split('|');
    const live = Date.now() - Number(at || 0) < 6000;
    if (live && owner !== world) return; // A newer connection's handler answers.
    if (card) {
      if (!live || typeof window.__lgLabCommand !== 'function') return;
      event.preventDefault(); event.stopImmediatePropagation();
      try { window.__lgLabCommand(JSON.stringify({ action: 'card', key: event.keyCode })); } catch { /* The card stays. */ }
      return;
    }
    if (root?.dataset.holyBack === String(event.timeStamp)) return;
    if (root) root.dataset.holyBack = String(event.timeStamp);
    event.preventDefault(); event.stopImmediatePropagation();
    if (pendingBack) return;
    pendingBack = true;
    showReturning();
    if (live && typeof window.__lgLabCommand === 'function') {
      // Heartbeat proves a connection exists, not that the player can answer.
      // Navigate locally if CDP is still stuck on the old page after one press.
      exitTimer = setTimeout(leave, 800);
      exitTimer.unref?.();
      try { window.__lgLabCommand(JSON.stringify({ action: 'back' })); return; } catch { /* Go home directly below. */ }
    }
    leave();
  }, true);
}

// The end of a title and the pause menu, over the player (top page, bridge's isolated world):
// the next episode with a countdown, the last one available, a film's «Volver al inicio» and
// similar films, or the paused video's choices. The computer decides; this only draws, counts
// down and passes clicks (and pointer hovers) back.
export function holyEndCard(data) {
  if (window.top !== window || !document.documentElement) return false;
  document.querySelector('holy-end')?.remove();
  const make = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text) node.textContent = text; return node; };
  const host = document.createElement('holy-end');
  host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;display:block;pointer-events:none';
  const root = host.attachShadow({ mode: 'closed' });
  const css = `*{box-sizing:border-box}
    .w{position:absolute;inset:0;font-family:system-ui,"LG Smart UI",Arial,sans-serif;color:#fff;animation:in .35s ease}
    .shade{position:absolute;inset:0;background:linear-gradient(0deg,rgba(0,0,0,.95) 0%,rgba(0,0,0,.7) 38%,rgba(0,0,0,.15) 70%,transparent 100%)}
    .shade.pause{background:linear-gradient(0deg,rgba(0,0,0,.95) 0%,rgba(0,0,0,.78) 30%,rgba(0,0,0,.42) 58%,rgba(0,0,0,.55) 78%,rgba(0,0,0,.85) 100%)}
    .p{position:absolute;left:110px;right:110px;bottom:90px;pointer-events:auto}
    .k{font-size:24px;font-weight:800;letter-spacing:5px;color:#e50914;margin-bottom:14px}
    h1{font-size:58px;line-height:1.05;margin:0 0 10px;font-weight:800}
    .sub{font-size:28px;color:#cfcfcf;margin:0 0 34px}
    .row{display:flex;gap:26px;align-items:flex-end}
    .next{display:flex;gap:30px;align-items:center}
    .thumb{width:420px;height:236px;border-radius:12px;background:#222 center/cover no-repeat;flex:none;box-shadow:0 10px 40px rgba(0,0,0,.6)}
    .b{position:relative;overflow:hidden;min-width:250px;height:76px;padding:0 34px;border-radius:10px;border:0;font:700 28px system-ui,Arial,sans-serif;color:#fff;background:rgba(109,109,110,.7);display:flex;align-items:center;gap:14px;cursor:pointer;transition:transform .15s}
    .b .fill{position:absolute;left:0;top:0;bottom:0;width:0;background:rgba(255,255,255,.28)}
    .b span{position:relative}
    .b svg{position:relative;width:30px;height:30px;fill:currentColor;flex:none}
    .b.f{background:#fff;color:#000;transform:scale(1.06)}
    .b.f .fill{background:rgba(0,0,0,.14)}
    .tile{width:230px;flex:none;border-radius:10px;overflow:hidden;background:#1d1d1d;border:4px solid transparent;cursor:pointer;transition:transform .15s}
    .tile .img{height:330px;background:#2a2a2a center/cover no-repeat}
    .tile .t{padding:10px 12px;font-size:21px;line-height:1.2;height:68px;overflow:hidden}
    .tile .m{color:#46d369;font-weight:700;font-size:19px;padding:0 12px 10px}
    .tile.f{border-color:#fff;transform:scale(1.06)}
    .home{width:230px;height:412px;flex:none;border-radius:10px;border:4px solid transparent;background:rgba(109,109,110,.55);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;font-size:26px;font-weight:700;cursor:pointer;text-align:center;transition:transform .15s}
    .home svg{width:64px;height:64px;fill:currentColor}
    .home.f{background:#fff;color:#000;transform:scale(1.06)}
    .head{position:absolute;left:110px;right:110px;top:76px;pointer-events:none}
    .head h1{font-size:64px;letter-spacing:-.5px;text-shadow:0 4px 24px rgba(0,0,0,.6);margin:0 0 8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .head .sub{font-size:32px;color:#e6e6e6;margin:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-shadow:0 2px 14px rgba(0,0,0,.7)}
    .time{display:flex;align-items:center;gap:22px;margin-top:28px;max-width:960px;font-size:24px;color:#d0d0d0;font-variant-numeric:tabular-nums}
    .track{flex:1;height:8px;border-radius:4px;background:rgba(255,255,255,.22);overflow:hidden}
    .track span{display:block;height:100%;background:#e50914;border-radius:4px}
    .bar{position:absolute;left:110px;right:110px;bottom:64px;pointer-events:none}
    .acts{display:flex;gap:20px;align-items:stretch;padding:10px 6px}
    .a{pointer-events:auto;flex:0 1 330px;min-width:0;height:118px;display:flex;align-items:center;gap:18px;padding:0 24px;border-radius:14px;border:3px solid rgba(255,255,255,.16);background:rgba(28,28,30,.82);color:#fff;font-family:inherit;text-align:left;cursor:pointer;transition:transform .15s ease,background .15s ease,border-color .15s ease}
    .a.wide{flex-basis:500px;padding-left:12px}
    .a .ic{flex:none;width:56px;height:56px;border-radius:50%;background:rgba(255,255,255,.14);display:flex;align-items:center;justify-content:center}
    .a .ic svg{width:28px;height:28px;fill:currentColor}
    .a .th{flex:none;width:160px;height:90px;border-radius:9px;background:#333 center/cover no-repeat;position:relative;overflow:hidden}
    .a .th svg{position:absolute;left:50%;top:50%;width:40px;height:40px;margin:-20px 0 0 -20px;fill:#fff;filter:drop-shadow(0 2px 6px rgba(0,0,0,.8))}
    .a .tx{display:flex;flex-direction:column;justify-content:center;min-width:0;gap:6px}
    .a strong{font-size:29px;font-weight:700;line-height:1.1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .a small{font-size:21px;line-height:1.2;color:#b9b9b9;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .a.f{background:#fff;color:#000;border-color:#fff;transform:scale(1.06);box-shadow:0 12px 40px rgba(0,0,0,.55)}
    .a.f .ic{background:#e50914;color:#fff}
    .a.f small{color:#4a4a4a}
    .a.now{border-color:rgba(229,9,20,.85)}
    .hint{margin:20px 6px 0;font-size:22px;color:#c4c4c4;display:flex;gap:28px;flex-wrap:wrap}
    .hint b{display:inline-block;min-width:40px;padding:2px 10px;margin-right:8px;border-radius:6px;background:rgba(255,255,255,.16);color:#fff;font-weight:700;text-align:center}
    @keyframes in{from{opacity:0}to{opacity:1}}`;
  // Pages with a strict CSP (pixeldrain's files: default-src 'self') refuse a <style> element, so
  // the card was drawn unstyled and clicks fell through to the video. A constructed sheet is not
  // subject to style-src; the <style> element stays as the fallback.
  try { const sheet = new CSSStyleSheet(); sheet.replaceSync(css); root.adoptedStyleSheets = [sheet]; }
  catch { const style = document.createElement('style'); style.textContent = css; root.append(style); }
  // Icons are drawn (the TV's font lacks several symbols): inline SVG is not blocked by CSP.
  const PATHS = {
    play: 'M8 5v14l11-7z', previous: 'M6 6h2v12H6zM9.5 12 18 18V6z', next: 'M16 6h2v12h-2zM6 18l8.5-6L6 6z',
    list: 'M3 5h3v3H3zm5 0h13v3H8zM3 10.5h3v3H3zm5 0h13v3H8zM3 16h3v3H3zm5 0h13v3H8z',
    language: 'M12 2a10 10 0 100 20 10 10 0 000-20zm6.9 6h-2.9a15.6 15.6 0 00-1.4-3.6A8 8 0 0118.9 8zM12 4c.8 1.2 1.5 2.5 1.9 4h-3.8c.4-1.5 1.1-2.8 1.9-4zM4.3 14a8.2 8.2 0 010-4h3.4a16.5 16.5 0 000 4zm.8 2h2.9c.3 1.3.8 2.5 1.4 3.6A8 8 0 015.1 16zM8 8H5.1a8 8 0 014.3-3.6C8.8 5.5 8.3 6.7 8 8zm4 12c-.8-1.2-1.5-2.5-1.9-4h3.8c-.4 1.5-1.1 2.8-1.9 4zm2.3-6H9.7a14.7 14.7 0 010-4h4.6a14.7 14.7 0 010 4zm.3 5.6c.6-1.1 1.1-2.3 1.4-3.6h2.9a8 8 0 01-4.3 3.6zm1.7-5.6a16.5 16.5 0 000-4h3.4a8.2 8.2 0 010 4z',
    server: 'M4 4h16v6H4zm2 2v2h2V6zM4 14h16v6H4zm2 2v2h2v-2z', home: 'M12 3 2 12h3v8h6v-6h2v6h6v-8h3z'
  };
  const icon = name => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', PATHS[name] || PATHS.play); path.setAttribute('fill-rule', 'evenodd');
    svg.append(path);
    return svg;
  };
  const clock = seconds => { const s = Math.max(0, Math.floor(Number(seconds) || 0)), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, r = String(s % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`; };
  const wrap = make('div', 'w');
  const panel = make('div', 'p');
  const shade = make('div', 'shade');
  wrap.append(shade);
  const call = payload => { try { window.__lgLabCommand?.(JSON.stringify(payload)); } catch { /* Remote keys still work. */ } };
  const send = index => call({ action: 'card', choose: index });
  const options = [];
  let hint = null;
  const option = (node, index) => {
    node.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); send(index); });
    // The magic remote's pointer moves the focus too, so OK after pointing chooses what is lit.
    node.addEventListener('mouseenter', () => { focus(index, true); call({ action: 'card', focus: index }); });
    options[index] = node; return node;
  };
  const image = (node, url) => { if (url) node.style.backgroundImage = `url("${String(url).replace(/["\\]/g, '')}")`; return node; };
  let fill = null, label = null, timer = null, left = Number(data.seconds) || 0;
  if (data.mode === 'next') {
    panel.append(make('div', 'k', 'SIGUIENTE CAPÍTULO'), make('h1', '', data.title || ''), make('p', 'sub', data.next || ''));
    const next = make('div', 'next');
    const play = option(make('button', 'b'), 0);
    fill = make('div', 'fill'); label = make('span', '', `Ver ahora · ${left}`);
    play.append(fill, icon('play'), label);
    const actions = make('div', 'row');
    actions.style.flexDirection = 'column'; actions.style.alignItems = 'flex-start';
    actions.append(play, option(make('button', 'b'), 1));
    options[1].append(icon('list'), make('span', '', 'Ver capítulos'));
    next.append(image(make('div', 'thumb'), data.image), actions);
    panel.append(next);
    // The bar fills in the time the computer waits before playing the next episode.
    requestAnimationFrame(() => { fill.style.transition = `width ${left}s linear`; fill.style.width = '100%'; });
    timer = setInterval(() => { left = Math.max(0, left - 1); label.textContent = `Ver ahora · ${left}`; if (!left) clearInterval(timer); }, 1000);
  } else if (data.mode === 'pause') {
    // The paused video, dimmed: what it is and where it stopped at the top, the choices below.
    shade.className = 'shade pause';
    const head = make('div', 'head');
    head.append(make('div', 'k', data.kicker || 'EN PAUSA'), make('h1', '', data.title || ''));
    if (data.next) head.append(make('p', 'sub', data.next));
    const duration = Number(data.duration) || 0, at = Math.min(Number(data.at) || 0, duration || Infinity);
    if (duration > 0) {
      const time = make('div', 'time'), track = make('div', 'track'), done = make('span');
      done.style.width = Math.min(100, at / duration * 100).toFixed(1) + '%';
      track.append(done);
      time.append(make('span', '', clock(at)), track, make('span', '', clock(duration)), make('span', '', 'quedan ' + Math.max(1, Math.round((duration - at) / 60)) + ' min'));
      head.append(time);
    }
    const bar = make('div', 'bar');
    const row = make('div', 'acts');
    (data.buttons || []).forEach((entry, index) => {
      const button = option(make('button', 'a' + (entry.image ? ' wide' : '') + (entry.current ? ' now' : '')), index);
      if (entry.image) { const thumb = image(make('span', 'th'), entry.image); thumb.append(icon(entry.icon)); button.append(thumb); }
      else { const circle = make('span', 'ic'); circle.append(icon(entry.icon)); button.append(circle); }
      const text = make('span', 'tx');
      text.append(make('strong', '', entry.label || ''));
      if (entry.detail) text.append(make('small', '', entry.detail));
      button.append(text);
      row.append(button);
    });
    hint = make('p', 'hint');
    bar.append(row, hint);
    wrap.append(head);
    panel.className = 'p-none';
    panel.append(bar);
  } else if (data.mode === 'last') {
    panel.append(make('div', 'k', 'TERMINASTE'), make('h1', '', data.title || ''), make('p', 'sub', 'Es el último capítulo disponible por ahora.'));
    const back = option(make('button', 'b'), 0); back.append(icon(data.episodes === false ? 'home' : 'list'), make('span', '', data.episodes === false ? 'Volver al inicio' : 'Ver capítulos'));
    panel.append(back);
  } else {
    panel.append(make('div', 'k', 'TERMINASTE'), make('h1', '', data.title || ''), make('p', 'sub', (data.options || []).length ? '¿Vuelves al inicio o ves algo parecido?' : ''));
    const row = make('div', 'row');
    const home = option(make('div', 'home'), 0); home.append(icon('home'), make('div', '', 'Volver al inicio'));
    row.append(home);
    (data.options || []).slice(0, 4).forEach((entry, index) => {
      const tile = option(make('div', 'tile'), index + 1);
      tile.append(image(make('div', 'img'), entry.poster), make('div', 't', entry.title || ''));
      if (entry.match) tile.append(make('div', 'm', `${entry.match} % para ti`));
      row.append(tile);
    });
    panel.append(row);
  }
  // Keys shown as keys; the pause menu says how to leave it and how to come back.
  const keys = text => {
    if (!hint) return;
    hint.textContent = '';
    for (const part of String(text || '').split(' · ')) {
      const [key, ...rest] = part.split(' ');
      const item = make('span'); item.append(make('b', '', key), document.createTextNode(rest.join(' '))); hint.append(item);
    }
  };
  function focus(index, stopped) {
    options.forEach((node, at) => node.classList.toggle('f', at === index));
    if (data.mode === 'pause') keys(index >= 0 ? data.hint || '←→ Elegir · OK Aceptar · ↓ Controles del vídeo' : data.hintOut || '↑ Volver al menú · OK Seguir viendo');
    if (stopped && fill) { clearInterval(timer); fill.style.transition = 'none'; fill.style.width = '0'; label.textContent = 'Ver ahora'; }
  }
  focus(data.mode === 'pause' ? (Number.isInteger(data.start) ? data.start : -1) : 0, false);
  wrap.append(panel); root.append(wrap);
  document.documentElement.append(host);
  window.__holyEnd = { focus, remove() { clearInterval(timer); host.remove(); } };
  return true;
}

// One automation step in one frame: report the videos, and if none is playing yet,
// press the site's own play control or ask its <video> to play. It only clicks known
// player controls and server buttons of the supported sites, never ads or links.
export function holyAutoplay(options = {}) {
  const state = window.__holyAuto || (window.__holyAuto = { steps: 0, clicked: {} });
  state.steps++;
  const visible = node => { const rect = node.getBoundingClientRect(); return rect.width > 20 && rect.height > 20 && getComputedStyle(node).visibility !== 'hidden'; };
  // Some players (ok.ru) keep their <video> inside a shadow root.
  const deep = (selector, root = document, out = []) => {
    out.push(...root.querySelectorAll(selector));
    for (const node of root.querySelectorAll('*')) if (node.shadowRoot) deep(selector, node.shadowRoot, out);
    return out;
  };
  let videos = [...document.querySelectorAll('video')];
  if (!videos.length) videos = deep('video');
  // A pause after playback is an explicit hold, including during startup or a reconnect.
  // DOM data survives the isolated world of a previous computer connection.
  state.observed ||= new WeakSet();
  for (const video of videos) {
    if (!video.paused && video.currentTime > 0 && video.dataset) video.dataset.holySeenPlaying = '1';
    if (state.observed.has(video)) continue;
    state.observed.add(video);
    video.addEventListener?.('pause', () => {
      if (!video.ended && video.currentTime > 0 && video.dataset?.holySeenPlaying === '1') video.dataset.holyUserPaused = '1';
    });
    video.addEventListener?.('play', () => {
      if (video.dataset) { if (video.currentTime > 0) video.dataset.holySeenPlaying = '1'; delete video.dataset.holyUserPaused; }
    });
    video.addEventListener?.('ended', () => { if (video.dataset) delete video.dataset.holyUserPaused; });
  }
  // A provider can emit play/pause while loading at zero: that is not a user hold.
  // Clear stale zero-time markers from earlier runtimes as well.
  for (const video of videos) if (video.currentTime === 0 && video.dataset) { delete video.dataset.holySeenPlaying; delete video.dataset.holyUserPaused; }
  // Validation runs keep the TV silent.
  if (options.mute) for (const video of videos) video.muted = true;
  const report = videos.map(video => ({ t: video.currentTime, d: Number.isFinite(video.duration) ? video.duration : 0, paused: video.paused, userPaused: video.dataset?.holyUserPaused === '1', ready: video.readyState, network: video.networkState, mediaError: video.error?.code || 0, bufferAhead: (() => { for (let i = 0; i < (video.buffered?.length || 0); i++) if (video.buffered.start(i) <= video.currentTime && video.buffered.end(i) >= video.currentTime) return video.buffered.end(i) - video.currentTime; return 0; })(), area: video.clientWidth * video.clientHeight, ended: video.ended }));
  // Hidden: webOS put Holy behind another app (or is switching off); a later close is not an accident.
  const out = { url: location.href, top: window.top === window, videos: report, action: '', hidden: document.hidden === true,
    blockedCloses: Number(document.documentElement?.dataset.holyBlockedCloses || 0),
    heapMB: typeof performance === 'undefined' ? 0 : Math.round((performance.memory?.usedJSHeapSize || 0) / 1048576) };
  if (videos.some(video => !video.paused && video.currentTime > 0)) return out;
  if (options.passive || report.some(video => video.userPaused && !video.ended)) return out;
  const once = (key, every = 4) => { const last = state.clicked[key]; if (last && state.steps - last < every) return false; state.clicked[key] = state.steps; return true; };
  // 1. Ask the main video to play (the step runs with a user gesture). With data it
  //    starts at once; without, play() makes lazy players load it.
  const main = videos.filter(video => !video.ended).sort((a, b) => b.readyState - a.readyState || b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
  const ready = main && main.readyState >= 2 ? main : null;
  if (main && main.paused && once('video', main.readyState >= 2 ? 2 : 5)) { const promise = main.play(); if (promise?.catch) promise.catch(() => {}); out.action = 'play'; if (ready) return out; }
  // 2. The player's own big play button.
  const buttons = ['.jw-display-icon-display', '.jw-icon-display', '.dplayer-mobile-play', '.dplayer-play-icon', '.vjs-big-play-button', '.plyr__control--overlaid',
    '.fp-play', '.mejs-overlay-button', '.vid_play', '.html5-vpl_panel_play', '.videoplayer_play', '[data-module="VideoPlayer"] .play', '.play-wrapper', '#vplayer .play', '.play-button', '.btn-play', 'button[aria-label="Play"]', 'button[aria-label="Reproducir"]'];
  if (!ready) for (const selector of buttons) {
    const button = document.querySelector(selector);
    if (button && visible(button) && once(selector)) { button.click(); out.action = 'click ' + selector; return out; }
  }
  const host = location.hostname;
  // ok.ru with autoplay sometimes waits for a press on its video area.
  if (/(^|\.)ok\.ru$/.test(host) && state.steps >= 3) {
    const area = document.querySelector('.vid_play, .one-video-player_display-w, .uv-display_controls-wrapper_inner');
    if (area && visible(area) && once('okru', 4)) { area.click(); out.action = 'ok.ru area'; return out; }
  }
  // 3. Site pages, when the direct player could not be resolved on the Mac.
  if (out.top && /(^|\.)jkanime\.net$/.test(host) && !/\/jkplayer\//.test(location.pathname)) {
    const frame = document.querySelector('iframe.player_conte[src^="https://jkanime.net/jkplayer/"]');
    if (frame && once('jk-frame', 99)) { location.assign(frame.src); out.action = 'open jkplayer'; return out; }
  }
  if (out.top && /^(www\.)?cuevana3[a-z]?\.pro$/.test(host)) {
    const server = document.querySelector('.tab-video-item li[data-server]');
    if (server && once('cuevana-server', 99)) { server.click(); out.action = 'cuevana server'; return out; }
  }
  if (/(^|\.)playlatinsrc\.co$/.test(host)) {
    // player-assist already put Mixdrop first; start it when the list waits for a click.
    const active = document.querySelector('#_sourceList li.active') || document.querySelector('#_sourceList li[data-link]');
    const loaded = [...document.querySelectorAll('iframe')].some(frame => /^https?:/.test(frame.src) && visible(frame));
    if (active && !loaded && once('playlatin', 6)) { active.click(); out.action = 'playlatin server'; return out; }
  }
  return out;
}

// Once playing, the player fills the screen: the frame that holds it is pinned
// over the page (Netflix-like), without touching the player's own controls.
export function holyTheater() {
  if (window.top !== window || window.__holyTheater) return false;
  const playing = [...document.querySelectorAll('video')].some(video => !video.paused);
  const target = playing ? null : [...document.querySelectorAll('iframe')]
    .map(frame => ({ frame, rect: frame.getBoundingClientRect() }))
    .filter(({ rect }) => rect.width * rect.height > innerWidth * innerHeight * 0.12)
    .sort((a, b) => b.rect.width * b.rect.height - a.rect.width * a.rect.height)[0]?.frame;
  const style = document.createElement('style');
  style.textContent = 'html,body{background:#000!important;overflow:hidden!important}' +
    (target ? '[data-holy-theater]{position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;max-width:none!important;max-height:none!important;margin:0!important;border:0!important;z-index:2147483646!important;background:#000!important}' : '');
  if (target) target.setAttribute('data-holy-theater', '');
  (document.head || document.documentElement).append(style);
  Object.defineProperty(window, '__holyTheater', { value: true });
  return !!target;
}

// Resume the observed feature, never an unrelated advert in an earlier frame.
// A known duration is a strict match; an unknown duration prefers the longest
// ready feature and then its rendered area. The helpers include shadow DOM.
export function holySeek(seconds, expectedDuration = 0) {
  const deep = (root, out = []) => { out.push(...root.querySelectorAll('video')); for (const node of root.querySelectorAll('*')) if (node.shadowRoot) deep(node.shadowRoot, out); return out; };
  const candidates = [...new Set(deep(document))].filter(video => Number.isFinite(video.duration) && video.duration > seconds + 30 && video.readyState >= 1);
  const matching = expectedDuration > 60 ? candidates.filter(video => Math.abs(video.duration - expectedDuration) < 2) : candidates;
  const video = matching.sort((a,b) => b.duration - a.duration || b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
  if (!video) return false;
  try { if (Math.abs(video.currentTime - seconds) > 5) video.currentTime = seconds; } catch { return false; }
  // Some players accept the assignment syntactically but defer/ignore the seek.
  return Number.isFinite(video.currentTime) && Math.abs(video.currentTime - seconds) <= 5;
}

export async function holyResume(expectedDuration = 0) {
  const deep = (root, out = []) => { out.push(...root.querySelectorAll('video')); for (const node of root.querySelectorAll('*')) if (node.shadowRoot) deep(node.shadowRoot, out); return out; };
  const candidates = [...new Set(deep(document))].filter(video => Number.isFinite(video.duration) && video.duration > 60 && !video.ended);
  const matching = expectedDuration > 60 ? candidates.filter(video => Math.abs(video.duration - expectedDuration) < 2) : candidates;
  const video = matching.sort((a,b) => b.duration - a.duration || b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
  if (!video) return false;
  let timer;
  try {
    await Promise.race([video.play(), new Promise((resolve,reject) => { timer = setTimeout(() => reject(Error('play timed out')), 2500); })]);
    return !video.paused;
  } catch { return false; } finally { clearTimeout(timer); }
}

export const seekSource = (seconds, expectedDuration = 0) => `(${holySeek.toString()})(${Number(seconds) || 0},${Number(expectedDuration) || 0})`;
export const resumeSource = expectedDuration => `(${holyResume.toString()})(${Number(expectedDuration) || 0})`;
export const curtainSource = data => `(${holyCurtain.toString()})(${JSON.stringify(data)},${homeAddressMatches.toString()});`;
export const remoteSource = (homes, home = '', world = '') => `(${holyRemote.toString()})(${JSON.stringify(homes)},${JSON.stringify(home)},${JSON.stringify(world)},${homeAddressMatches.toString()});`;
// The live connection stamps each page every couple of seconds.
export const heartbeatSource = world => `document.documentElement&&(document.documentElement.dataset.holyBridge=${JSON.stringify(world)}+'|'+Date.now())`;
export const autoplaySource = options => `(${holyAutoplay.toString()})(${JSON.stringify(options || {})})`;
export const theaterSource = `(${holyTheater.toString()})()`;
export const endCardSource = data => `(${holyEndCard.toString()})(${JSON.stringify(data)})`;
// Marks every frame while the end card is up, so OK and the arrows reach it from the player's iframe.
// true: the card takes OK and the arrows; 'menu': only ↑ (pause panel not entered); false: gone.
export const cardFlagSource = value => (value ? `document.documentElement&&(document.documentElement.dataset.holyCard=${JSON.stringify(value === 'menu' ? 'menu' : '1')})`
  : 'document.documentElement&&delete document.documentElement.dataset.holyCard,window.top===window&&window.__holyEnd&&window.__holyEnd.remove()');
