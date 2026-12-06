// Painel, Revisão tab (Task 9): every item of the month, as filtered, on one scrolling page with its
// media, caption and decisions, nothing behind a click. Media links are signed in batches and set
// only when a card nears the viewport (a video plays its light preview with a poster, the final file
// only if the preview is missing); a video pauses when it leaves, and one plays at a time.
// Cards are kept by item id across renders, so an action rebuilds only the card that changed and the
// scroll position holds.
import { KIND, PILAR, REDE, aAssinar, aprovaveis, bloqueioDeAprovar, caminhosDePrevia, diaSP, horaSP, revisaoPorDia, rotulo, situacaoDoItem, urlFresca } from './logica.js';

const LOTE_URLS = 100; // paths per createSignedUrls call
const cache = new Map(); // path → { url (null = could not sign), em }
let fila = Promise.resolve(); // signing runs one batch at a time, so a card waits for the prefetch instead of signing twice
const cartoes = new Map(); // item id → { assinatura, card }
let ctx = null;

const classe = (situacao) => `s-${situacao.toLowerCase()}`;
const ehVideo = (caminho) => /\.(mp4|mov|webm)$/i.test(caminho);
// A media file and, for a video, its preview and poster: all signed in the same batch.
const aAbrir = (c) => {
  const p = caminhosDePrevia(c);
  return p ? [c, p.video, p.capa] : [c];
};
const fixo = (i) => i.linhas.length > 0 && i.linhas.every((l) => l.estado === 'publicado'); // same rule as the drawer

async function assinarFaltando(caminhos) {
  const agora = Date.now();
  const faltam = aAssinar(caminhos, cache, agora);
  for (let k = 0; k < faltam.length; k += LOTE_URLS) {
    const { data, error } = await ctx.assinar(faltam.slice(k, k + LOTE_URLS));
    if (error) {
      console.error('painel: links da prévia', error);
      return;
    }
    for (const f of data) cache.set(f.path, { url: f.error ? null : f.signedUrl, em: agora });
  }
}
function urls(caminhos) {
  fila = fila.then(() => assinarFaltando(caminhos)).catch((e) => console.error('painel: links da prévia', e));
  return fila.then(() => caminhos.map((c) => cache.get(c)));
}

// --- Lazy media ----------------------------------------------------------------------------------

async function preencher(card) {
  const midias = [...card.querySelectorAll('[data-caminho]')];
  if (!midias.length || (card.dataset.em && urlFresca({ em: Number(card.dataset.em) }, Date.now()))) return;
  card.dataset.em = String(Date.now()); // claimed: a second intersection does not fill it twice
  const caminhos = midias.map((m) => aAbrir(m.dataset.caminho));
  const links = await urls(caminhos.flat());
  // Freshness is the oldest link's signing time (the prefetch may be older than this fill), not now.
  card.dataset.em = String(Math.min(...links.map((l) => l?.em ?? Date.now())));
  let k = 0;
  midias.forEach((m, n) => {
    const [final, previa, capa] = caminhos[n].map(() => links[k++]?.url);
    const url = previa ?? final; // no preview: the final file, without a poster
    if (!url) return m.replaceWith(ctx.el('p', { class: 'midia-vazia' }, 'Não foi possível abrir este arquivo.'));
    if (previa && capa) m.poster = capa;
    if (m.src !== url && !(m.tagName === 'VIDEO' && !m.paused)) m.src = url;
  });
}

const perto = typeof IntersectionObserver === 'function' && new IntersectionObserver(
  (entradas) => entradas.forEach((e) => e.isIntersecting && preencher(e.target)),
  { rootMargin: '400px 0px' },
);
const visivel = typeof IntersectionObserver === 'function' && new IntersectionObserver((entradas) => {
  for (const e of entradas) if (!e.isIntersecting) for (const v of e.target.querySelectorAll('video')) v.pause();
});

// One video at a time on the whole page (the drawer's preview included).
document.addEventListener('play', (ev) => {
  for (const v of document.querySelectorAll('video')) if (v !== ev.target) v.pause();
}, true);

function soltar(card) {
  if (!perto) return;
  perto.unobserve(card);
  visivel.unobserve(card);
}

function midia(i) {
  const { el } = ctx;
  const formato = i.kind === 'estatico' || i.kind === 'carrossel' ? 'quatro-cinco' : 'nove-dezesseis';
  if (ctx.demo) return el('div', { class: `midia-revisao ${formato} vazia` }, 'Prévia indisponível na demonstração');
  if (!i.arquivos?.length) return el('div', { class: `midia-revisao ${formato} vazia` }, 'Sem mídia montada');
  const pedaco = (c) =>
    ehVideo(c)
      ? el('video', { controls: '', playsinline: '', preload: 'none', dataset: { caminho: c } })
      : el('img', { alt: '', loading: 'lazy', decoding: 'async', dataset: { caminho: c } });
  if (i.arquivos.length === 1) return el('div', { class: `midia-revisao ${formato}` }, pedaco(i.arquivos[0]));
  const total = i.arquivos.length;
  const contagem = el('span', { class: 'contagem' }, `1/${total}`);
  const trilho = el('div', { class: 'trilho', tabindex: '0', 'aria-label': `${total} lâminas, deslize para o lado` }, ...i.arquivos.map(pedaco));
  trilho.addEventListener('scroll', () => (contagem.textContent = `${Math.round(trilho.scrollLeft / trilho.clientWidth) + 1}/${total}`), { passive: true });
  return el('div', { class: `midia-revisao ${formato} carrossel` }, trilho, contagem);
}

// --- Card ----------------------------------------------------------------------------------------

function cartao(i, agora) {
  const { el, acao, perguntar, abrirItem } = ctx;
  const bloqueio = i.aprovacao === 'aprovado' ? '' : bloqueioDeAprovar(i, agora);
  const card = el('article', { class: 'revisao-cartao', dataset: { id: i.id } });
  // Rebuilding shifts nothing above it, but "Carregando…" does while the month reloads: keep this card where it was.
  const decidir = async (corpo) => {
    const antes = card.getBoundingClientRect().top;
    await acao(corpo);
    const novo = cartoes.get(i.id)?.card;
    if (novo?.isConnected) window.scrollBy(0, novo.getBoundingClientRect().top - antes);
  };
  const pedirAjuste = async () => {
    const r = await perguntar({
      titulo: 'Pedir ajuste',
      texto: `${rotulo(KIND, i.kind)} · ${horaSP(i.quando)}`,
      botao: 'Pedir ajuste',
      campos: [el('label', {}, 'O que precisa mudar?', el('textarea', { name: 'comentario', rows: '3', required: '' }))],
    });
    const comentario = r?.comentario?.trim();
    if (comentario) await decidir({ acao: 'ajuste', id: i.id, comentario });
  };
  const linhas = [...i.linhas].sort((a, b) => b.rede.localeCompare(a.rede)); // Instagram first
  const texto = i.legenda || i.frase;
  const [ano, mes, dia] = diaSP(i.quando).split('-');
  card.append(
    midia(i),
    el(
      'div',
      { class: 'revisao-corpo' },
      el(
        'header',
        { class: 'revisao-topo' },
        el('h4', {}, rotulo(KIND, i.kind)),
        el('span', { class: `pilula ${classe(i.situacao)}` }, i.situacao),
      ),
      el(
        'p',
        { class: 'meta' },
        `${dia}/${mes}/${ano} · ${horaSP(i.quando)} · ${rotulo(PILAR, i.pilar)} · `,
        el('span', { class: `tom tom-${String(i.tom).toLowerCase()}` }, `Tom ${i.tom}`),
      ),
      linhas.length > 0 &&
        el(
          'p',
          { class: 'redes' },
          ...linhas.map((l) => {
            const s = situacaoDoItem(i, [l]);
            return el('span', { class: `pilula ${classe(s)}` }, `${rotulo(REDE, l.rede)}: ${s}`);
          }),
        ),
      i.montagem === 'falhou' && el('p', { class: 'aviso' }, `A montagem falhou${i.montagem_erro ? `: ${i.montagem_erro}` : '.'}`),
      i.aprovacao === 'ajuste' && !!i.comentario && el('p', { class: 'aviso' }, `Ajuste pedido: ${i.comentario}`),
      !!texto && el('p', { class: 'texto' }, texto),
      i.kind === 'carrossel' && i.laminas?.length > 0 &&
        el('div', { class: 'extra' }, el('h5', {}, 'Lâminas'), el('ol', {}, ...i.laminas.map((t) => el('li', {}, t)))),
      i.kind === 'reel_interativo' && i.mensagens?.length > 0 &&
        el('div', { class: 'extra' }, el('h5', {}, 'Mensagens'), el('ol', {}, ...i.mensagens.map((t) => el('li', {}, t)))),
      fixo(i)
        ? el('p', { class: 'meta' }, 'Já publicado: não muda mais.')
        : el(
            'div',
            { class: 'revisao-acoes' },
            i.aprovacao !== 'aprovado' &&
              el(
                'button',
                {
                  type: 'button',
                  class: 'primario',
                  ...(bloqueio && { disabled: '', title: bloqueio }),
                  onclick: () => decidir({ acao: 'aprovar', ids: [i.id] }),
                },
                'Aprovar',
              ),
            i.aprovacao !== 'recusado' && el('button', { type: 'button', class: 'secundario', onclick: () => decidir({ acao: 'recusar', ids: [i.id] }) }, 'Recusar'),
            el('button', { type: 'button', class: 'secundario', onclick: pedirAjuste }, 'Pedir ajuste'),
            el('button', { type: 'button', class: 'link', onclick: () => abrirItem(i.id) }, 'Editar'),
            !!bloqueio && el('p', { class: 'dica' }, bloqueio),
          ),
    ),
  );
  return card;
}

// --- View ----------------------------------------------------------------------------------------

// secao: the tab panel; itens: the month's items after the filters; cb: { el, tituloDoDia, acao,
// perguntar, aprovarLote, abrirItem, assinar (paths → createSignedUrls result), demo, vazio (empty text) }.
export function renderRevisao(secao, itens, cb) {
  ctx = cb;
  const { el } = cb;
  const agora = new Date();
  const dias = revisaoPorDia(itens);
  const n = aprovaveis(itens, agora).length;
  const vistos = new Set();
  const grupos = [...dias].map(([dia, doDia]) =>
    el(
      'div',
      { class: 'grupo' },
      el('h3', { class: 'dia-titulo' }, cb.tituloDoDia(dia)),
      el(
        'div',
        { class: 'revisao-grade' },
        ...doDia.map((i) => {
          vistos.add(i.id);
          const assinatura = JSON.stringify(i) + bloqueioDeAprovar(i, agora);
          const velho = cartoes.get(i.id);
          if (velho?.assinatura === assinatura) return velho.card;
          if (velho) soltar(velho.card);
          const card = cartao(i, agora);
          cartoes.set(i.id, { assinatura, card });
          if (perto) {
            perto.observe(card);
            visivel.observe(card);
          } else preencher(card);
          return card;
        }),
      ),
    ),
  );
  for (const [id, { card }] of cartoes)
    if (!vistos.has(id)) {
      soltar(card);
      cartoes.delete(id);
    }
  secao.replaceChildren(
    el(
      'div',
      { class: 'revisao-barra' },
      el('span', { class: 'meta' }, itens.length === 1 ? '1 item' : `${itens.length} itens`),
      n > 0 &&
        el('button', { type: 'button', class: 'secundario', onclick: () => cb.aprovarLote(itens, 'Aprovar todos os visíveis?') }, `Aprovar todos os visíveis (${n})`),
    ),
    ...(grupos.length ? grupos : [el('p', { class: 'vazio' }, cb.vazio)]),
  );
  // Prefetch the links of everything on screen in a few batches; cards nearing the viewport use them.
  if (!cb.demo) urls(itens.flatMap((i) => (i.arquivos ?? []).flatMap(aAbrir)));
}
