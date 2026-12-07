// Painel page (Parte 3 spec, Tasks 6–7): e-mail + 6-digit code login, then the month's lote items with
// their queue rows in a calendar and a list, filtered; an item drawer with preview and actions,
// calendar drag, the Desempenho tab and the pause switch. Reads go straight to the database (RLS);
// every write goes through the painel Edge Function. ?demo=1 reads demo.json instead: no login, no
// network, actions only show a toast.
import {
  KIND,
  PILAR,
  REDE,
  SITUACOES,
  agruparPorDia,
  aprovaveis,
  caminhosDePrevia,
  diaSP,
  filtrar,
  gradeDoMes,
  horaSP,
  mesVizinho,
  nomeDoMes,
  novoQuandoAoSoltar,
  resumo,
  rotulo,
  semanaDe,
  situacaoDoItem,
} from './logica.js';
import { renderRevisao } from './revisao.js';

// Public by design: the anon key reads nothing by itself; RLS + eh_admin() guard every row. Never
// put any other key here.
const SUPABASE_URL = 'https://xlqubumtrbmlnyrijkxu.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_ud2MgNNqb0_zygyxMYfODQ_Q6Qf0TFJ';

const DEMO = new URLSearchParams(location.search).get('demo') === '1';
const SEMANA = ['S', 'T', 'Q', 'Q', 'S', 'S', 'D'];
const DIA_LONGO = new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });
const ESTADO_REDE = { agendado: 'Agendado', processando: 'Publicando', publicado: 'Publicado', falhou: 'Falhou', pulado: 'Pulado' };
const NUMEROS = {
  alcance: 'Alcance',
  visualizacoes: 'Visualizações',
  curtidas: 'Curtidas',
  comentarios: 'Comentários',
  salvamentos: 'Salvamentos',
  compartilhamentos: 'Compartilhamentos',
  visitas_perfil: 'Visitas ao perfil',
  seguidores: 'Seguidores',
};
const LOTE = 20; // ids per aprovar call: keeps each call well inside the function's time budget

const $ = (id) => document.getElementById(id);
const estado = {
  mes: null,
  aba: 'calendario',
  dia: null,
  aberto: null, // id of the item in the drawer
  filtros: { formato: '', pilar: '', tom: '', rede: '', situacao: '' },
  itens: [], // lote_itens rows + linhas (their publicacoes rows) + situacao
  publicacoes: [],
  metricas: [],
  pausado: false,
};
let db = null;
let demo = null;

function el(tag, props = {}, ...filhos) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k === 'dataset') Object.assign(e.dataset, v);
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  }
  e.append(...filhos.filter((f) => f != null && f !== false));
  return e;
}

const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const classe = (situacao) => `s-${situacao.toLowerCase()}`;
const tituloDoDia = (dia) => capital(DIA_LONGO.format(new Date(`${dia}T12:00:00Z`)));
const num = (n) => (n ?? 0).toLocaleString('pt-BR');
const quandoSP = (dia, hora) => `${dia}T${hora}:00-03:00`; // São Paulo: fixed offset since 2019
// replaceChildren would print false/null as text; el() drops them, this does the same for a container.
const vivos = (...filhos) => filhos.filter((f) => f != null && f !== false);
const publicado = (i) => i.linhas.some((l) => l.estado === 'publicado');

function falhou(r) {
  if (r.error) throw r.error;
  return r.data;
}

// --- Reads ---------------------------------------------------------------------------------------

// Header counts, the first month with something open and the pause flag. Also the admin probe: RLS
// hides every row from a non-admin, and publicacao_config always has 'pausado'.
async function lerGeral() {
  if (DEMO) {
    if (!demo) {
      const res = await fetch('demo.json');
      if (!res.ok)
        throw new Error(
          `Não foi possível ler os dados de demonstração (HTTP ${res.status}). Gere o demo.json localmente: npx tsx scripts/conteudo/painel/demo.ts <lote.json>`,
        );
      demo = await res.json();
    }
    const contar = (a) => demo.lote_itens.filter((i) => i.aprovacao === a).length;
    const abertos = demo.lote_itens.filter((i) => i.aprovacao === 'pendente' || i.aprovacao === 'ajuste');
    return {
      config: demo.publicacao_config,
      pendentes: contar('pendente'),
      ajustes: contar('ajuste'),
      primeiro: abertos.map((i) => i.mes).sort()[0],
    };
  }
  const contar = (a) => db.from('lote_itens').select('id', { count: 'exact', head: true }).eq('aprovacao', a);
  const [config, pendentes, ajustes, primeiro] = await Promise.all([
    db.from('publicacao_config').select('chave, valor'),
    contar('pendente'),
    contar('ajuste'),
    db.from('lote_itens').select('mes').in('aprovacao', ['pendente', 'ajuste']).order('mes').limit(1),
  ]);
  falhou(pendentes);
  falhou(ajustes);
  return { config: falhou(config), pendentes: pendentes.count ?? 0, ajustes: ajustes.count ?? 0, primeiro: falhou(primeiro)[0]?.mes };
}

async function lerMes(mes) {
  if (DEMO) {
    const publicacoes = demo.publicacoes.filter((p) => p.mes === mes);
    const ids = new Set(publicacoes.map((p) => p.id));
    return { itens: demo.lote_itens.filter((i) => i.mes === mes), publicacoes, metricas: demo.painel_metricas.filter((m) => ids.has(m.publicacao_id)) };
  }
  const [itens, publicacoes] = await Promise.all([
    db.from('lote_itens').select('*').eq('mes', mes).order('quando'),
    db.from('publicacoes').select('*').eq('mes', mes),
  ]);
  const pubs = falhou(publicacoes);
  // Only published rows have metrics; ids go in the URL, so ask in slices.
  const ids = pubs.filter((p) => p.estado === 'publicado').map((p) => p.id);
  const metricas = [];
  for (let i = 0; i < ids.length; i += 50)
    metricas.push(...falhou(await db.from('painel_metricas').select('publicacao_id, coletado_em, dados').in('publicacao_id', ids.slice(i, i + 50))));
  return { itens: falhou(itens), publicacoes: pubs, metricas };
}

// --- Writes, dialogs, toast ----------------------------------------------------------------------

// Held here, not looked up: the toast is moved into open dialogs, whose content gets replaced.
const toast = $('toast');
// A modal dialog makes the rest of the page inert and covers it: the toast goes inside the top one.
const colocarToast = () => ([...document.querySelectorAll('dialog[open]')].pop() ?? document.body).append(toast);
let fimDoToast;
function avisar(linhas, erro = false) {
  const t = toast;
  colocarToast();
  t.className = `toast${erro ? ' erro' : ''}`;
  t.setAttribute('role', erro ? 'alert' : 'status');
  t.replaceChildren(
    el('ul', {}, ...linhas.map((l) => el('li', {}, l))),
    el('button', { type: 'button', class: 'fechar', 'aria-label': 'Fechar aviso', onclick: () => (t.hidden = true) }, '×'),
  );
  t.hidden = false;
  clearTimeout(fimDoToast);
  if (!erro) fimDoToast = setTimeout(() => (t.hidden = true), linhas.length > 1 ? 10000 : 4000);
}

// A refusal (4xx) carries pt-BR motivos from the function; anything else is logged and summed up.
async function motivosDoErro(error) {
  const res = error.context;
  let corpo = null;
  if (res instanceof Response) corpo = await res.json().catch(() => null);
  console.error('painel:', error, corpo);
  if (res instanceof Response && res.status < 500 && corpo?.motivos?.length) return corpo.motivos;
  return ['Não foi possível concluir agora. Tente de novo em instantes.'];
}

// Every write: one or more bodies to the painel function, in order, stopping at the first refusal.
// The data is read again afterwards either way (a batch may have half gone through).
async function acao(...corpos) {
  if (DEMO) {
    avisar(['Demonstração: nada é gravado.']);
    return false;
  }
  document.body.classList.add('ocupado');
  const avisos = [];
  let erro = null;
  try {
    for (const body of corpos) {
      const { data, error } = await db.functions.invoke('painel', { body });
      if (error) {
        erro = await motivosDoErro(error);
        break;
      }
      avisos.push(...(data.avisos ?? []));
    }
  } finally {
    document.body.classList.remove('ocupado');
  }
  if (erro) avisar([...erro, ...avisos], true);
  else avisar(avisos.length ? avisos : ['Feito.']);
  await atualizar();
  return !erro;
}

// In-page confirm (no window.confirm): resolves with the form's named fields, or null on cancel.
function perguntar({ titulo, texto, botao, campos = [] }) {
  const d = $('pergunta');
  const form = el(
    'form',
    { method: 'dialog' },
    el('h2', {}, titulo),
    texto && el('p', {}, texto),
    ...campos,
    el(
      'div',
      { class: 'botoes' },
      el('button', { type: 'button', class: 'secundario', onclick: () => d.close('') }, 'Cancelar'),
      el('button', { type: 'submit', value: 'ok', class: 'primario' }, botao),
    ),
  );
  d.replaceChildren(form);
  d.returnValue = '';
  d.showModal();
  return new Promise((ok) =>
    d.addEventListener('close', () => ok(d.returnValue === 'ok' ? Object.fromEntries(new FormData(form)) : null), { once: true }),
  );
}

const campoDiaHora = (iso, mes) => [
  el(
    'label',
    {},
    'Dia',
    el('input', {
      type: 'date',
      name: 'dia',
      required: '',
      value: diaSP(iso),
      ...(mes && { min: `${mes}-01`, max: gradeDoMes(mes).flat().filter(Boolean).pop() }),
    }),
  ),
  el('label', {}, 'Hora', el('input', { type: 'time', name: 'hora', required: '', value: horaSP(iso) })),
];

// --- Login ---------------------------------------------------------------------------------------

function mostrarEntrar(mensagem = '') {
  $('painel').hidden = true;
  $('entrar').hidden = false;
  $('form-email').hidden = false;
  $('form-codigo').hidden = true;
  $('msg-entrar').textContent = mensagem;
}

async function enviarCodigo(ev) {
  ev.preventDefault();
  const botao = ev.target.querySelector('[type=submit]');
  botao.disabled = true;
  const email = $('email').value.trim();
  // The server checks painel_admins and only then sends; its answer is the same either way.
  let ok = false;
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/painel-codigo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON_KEY },
      body: JSON.stringify({ email }),
    });
    ok = res.ok;
  } catch (e) {
    console.error(e);
  }
  botao.disabled = false;
  if (!ok) {
    $('msg-entrar').textContent = 'Não foi possível pedir o código. Tente de novo.';
    return;
  }
  $('email-enviado').textContent = email;
  $('form-email').hidden = true;
  $('form-codigo').hidden = false;
  $('msg-entrar').textContent = '';
  $('codigo').focus();
}

async function conferirCodigo(ev) {
  ev.preventDefault();
  const botao = ev.target.querySelector('[type=submit]');
  botao.disabled = true;
  const { error } = await db.auth.verifyOtp({ email: $('email').value.trim(), token: $('codigo').value.trim(), type: 'email' });
  botao.disabled = false;
  if (error) {
    console.error(error);
    $('msg-entrar').textContent = 'Código inválido ou vencido.';
    return;
  }
  $('codigo').value = '';
  await abrirPainel();
}

// --- Painel --------------------------------------------------------------------------------------

// Signed in but the read failed: say so inside the painel, with a retry (Sair stays available).
function falhaAoCarregar(texto, deNovo) {
  $('msg').replaceChildren(texto, ' ', el('button', { type: 'button', class: 'link', onclick: deNovo }, 'Tentar de novo'));
}

async function abrirPainel() {
  if (!DEMO) {
    // A valid code is not enough: an app user's session must not open the painel. RLS and the
    // painel function refuse it on the server anyway; this only keeps the page from showing it.
    const { data: admin, error } = await db.rpc('eh_admin');
    if (error) {
      console.error(error);
      return mostrarEntrar('Não foi possível conferir o acesso. Tente de novo.');
    }
    if (!admin) {
      await db.auth.signOut({ scope: 'local' }); // local: never logs this person out of the app
      return mostrarEntrar('Acesso não autorizado.');
    }
  }
  $('entrar').hidden = true;
  $('painel').hidden = false;
  let geral;
  try {
    geral = await lerGeral();
  } catch (e) {
    console.error(e);
    return falhaAoCarregar('Não foi possível carregar o painel.', abrirPainel);
  }
  mostrarGeral(geral);
  // First month with something to decide; otherwise the current one.
  estado.mes ??= geral.primeiro ?? diaSP(new Date().toISOString()).slice(0, 7);
  await carregarMes();
}

function mostrarGeral({ config, pendentes, ajustes }) {
  $('pendentes').textContent = plural(pendentes, 'pendente', 'pendentes');
  $('pendentes').classList.toggle('atencao', pendentes > 0);
  $('ajustes').textContent = plural(ajustes, 'ajuste', 'ajustes');
  $('ajustes').classList.toggle('atencao', ajustes > 0);
  estado.pausado = config.find((c) => c.chave === 'pausado')?.valor === true;
  const p = $('pausa');
  p.className = `selo ${estado.pausado ? 'pausado' : 'ativo'}`;
  p.setAttribute('aria-checked', String(!estado.pausado));
  p.replaceChildren(estado.pausado ? 'Publicação pausada' : 'Publicação ativa', el('span', { class: 'acao' }, estado.pausado ? 'Retomar' : 'Pausar'));
}

async function trocarPausa() {
  const pausar = !estado.pausado;
  const ok = await perguntar(
    pausar
      ? { titulo: 'Pausar a publicação?', texto: 'Nada vai ao ar no Instagram nem no Facebook até você retomar.', botao: 'Pausar' }
      : { titulo: 'Retomar a publicação?', texto: 'Os itens aprovados voltam a sair nos horários marcados.', botao: 'Retomar' },
  );
  if (ok) await acao({ acao: 'pausar', pausado: pausar });
}

async function carregarMes() {
  $('mes-nome').textContent = capital(nomeDoMes(estado.mes));
  $('msg').textContent = 'Carregando…';
  const mes = estado.mes;
  let dados;
  try {
    dados = await lerMes(mes);
  } catch (e) {
    console.error(e);
    if (mes === estado.mes) falhaAoCarregar('Não foi possível carregar o mês.', carregarMes);
    return;
  }
  if (mes !== estado.mes) return; // the month changed while this one loaded
  estado.publicacoes = dados.publicacoes;
  estado.metricas = dados.metricas;
  estado.itens = dados.itens.map((i) => {
    const linhas = dados.publicacoes.filter((p) => p.item_id === i.id);
    return { ...i, linhas, situacao: situacaoDoItem(i, linhas) };
  });
  $('msg').textContent = '';
  montarFiltros();
  render();
}

async function atualizar() {
  try {
    mostrarGeral(await lerGeral());
  } catch (e) {
    console.error(e);
  }
  await carregarMes();
}

function montarFiltros() {
  const presentes = (campo, mapa) => [...new Set(estado.itens.map((i) => i[campo]))].sort().map((v) => [v, rotulo(mapa, v)]);
  const opcoes = {
    formato: ['Formato', presentes('kind', KIND)],
    pilar: ['Pilar', presentes('pilar', PILAR)],
    tom: ['Tom', [['A', 'Tom A'], ['B', 'Tom B']]],
    rede: ['Rede', Object.entries(REDE)],
    situacao: ['Situação', SITUACOES.map((s) => [s, s])],
  };
  $('filtros').replaceChildren(
    ...Object.entries(opcoes).map(([campo, [nome, lista]]) => {
      if (!lista.some(([v]) => v === estado.filtros[campo])) estado.filtros[campo] = '';
      const select = el(
        'select',
        { 'aria-label': nome, onchange: (ev) => ((estado.filtros[campo] = ev.target.value), render()) },
        el('option', { value: '' }, `${nome}: todos`),
        ...lista.map(([v, texto]) => el('option', { value: v }, texto)),
      );
      select.value = estado.filtros[campo];
      select.classList.toggle('ativo', select.value !== '');
      return select;
    }),
  );
}

function render() {
  for (const b of document.querySelectorAll('[role=tab]')) {
    const sel = b.dataset.aba === estado.aba;
    b.setAttribute('aria-selected', String(sel));
    b.tabIndex = sel ? 0 : -1;
  }
  for (const aba of ['calendario', 'lista', 'revisao', 'desempenho']) $(`aba-${aba}`).hidden = aba !== estado.aba;
  for (const s of $('filtros').children) s.classList.toggle('ativo', s.value !== '');
  $('filtros').hidden = estado.aba === 'desempenho';
  const n = aprovaveis(estado.itens, new Date()).length;
  $('lote').replaceChildren(
    ...(n && estado.aba !== 'desempenho' ? [el('button', { type: 'button', class: 'secundario', onclick: aprovarMes }, `Aprovar o mês (${n})`)] : []),
  );
  const itens = filtrar(estado.itens, estado.filtros);
  if (estado.aba === 'calendario') renderCalendario(itens);
  if (estado.aba === 'lista') renderLista(itens);
  if (estado.aba === 'revisao')
    renderRevisao($('aba-revisao'), itens, {
      el,
      tituloDoDia,
      acao,
      perguntar,
      aprovarLote,
      abrirItem,
      assinar: (caminhos) => db.storage.from('lotes').createSignedUrls(caminhos, 3600),
      demo: DEMO,
      vazio: estado.itens.length ? 'Nenhum item com esses filtros.' : 'Nenhum item neste mês.',
    });
  if (estado.aba === 'desempenho') renderDesempenho();
}

function chip(i) {
  const arrastavel = !publicado(i);
  return el(
    'span',
    {
      class: `chip ${i.superficie} ${classe(i.situacao)}${arrastavel ? ' arrastavel' : ''}`,
      dataset: { id: i.id },
      title: `${rotulo(KIND, i.kind)} · ${i.situacao}`,
      ...(arrastavel && { onpointerdown: (ev) => pegar(ev, i) }),
    },
    el('b', {}, horaSP(i.quando)),
    el('span', { class: 'rot' }, rotulo(KIND, i.kind)),
  );
}

function cartao(i) {
  const aviso =
    i.montagem === 'falhou'
      ? el('span', { class: 'aviso' }, 'Montagem falhou')
      : i.aprovacao === 'ajuste' && i.comentario
        ? el('span', { class: 'aviso' }, `Ajuste: ${i.comentario}`)
        : null;
  return el(
    'button',
    { type: 'button', class: 'cartao', dataset: { id: i.id }, onclick: () => abrirItem(i.id) },
    el('span', { class: 'hora' }, horaSP(i.quando)),
    el(
      'span',
      { class: 'corpo' },
      el('span', { class: 'titulo' }, rotulo(KIND, i.kind)),
      el('span', { class: 'frase' }, i.frase),
      el('span', { class: 'meta' }, `${rotulo(PILAR, i.pilar)} · Tom ${i.tom} · ${i.superficie === 'feed' ? 'Feed' : 'Story'}`),
      aviso,
    ),
    el('span', { class: `pilula ${classe(i.situacao)}` }, i.situacao),
  );
}

// --- Batch approval ------------------------------------------------------------------------------

async function aprovarLote(itens, titulo) {
  const ids = aprovaveis(itens, new Date()).map((i) => i.id);
  if (!ids.length) return avisar(['Nada pendente para aprovar aqui.']);
  const texto = `${ids.length === 1 ? '1 item pendente vai' : `${ids.length} itens pendentes vão`} para a fila do Instagram e do Facebook. Itens com horário vencido ficam como estão.`;
  if (!(await perguntar({ titulo, texto, botao: 'Aprovar' }))) return;
  const corpos = [];
  for (let k = 0; k < ids.length; k += LOTE) corpos.push({ acao: 'aprovar', ids: ids.slice(k, k + LOTE) });
  await acao(...corpos);
}
const storiesDaSemana = (dia) => {
  const dias = semanaDe(dia);
  return estado.itens.filter((i) => i.superficie === 'story' && dias.includes(diaSP(i.quando)));
};
const aprovarSemana = (dia) => aprovarLote(storiesDaSemana(dia), 'Aprovar todos os stories da semana?');
const aprovarMes = () => aprovarLote(estado.itens, `Aprovar ${nomeDoMes(estado.mes)}?`);

// --- Drawer --------------------------------------------------------------------------------------

async function carregarPrevia(i, caixa) {
  if (DEMO) {
    const video = i.midia_tipo === 'video';
    return caixa.replaceChildren(
      el(
        'div',
        { class: 'midia demo' },
        el('span', { class: 'play' }, video ? '▶' : '▦'),
        video ? 'Vídeo com som' : plural(i.arquivos.length, 'imagem', 'imagens'),
        el('small', {}, 'Na demonstração não há mídia.'),
      ),
    );
  }
  if (!i.arquivos?.length) return caixa.replaceChildren(el('p', { class: 'vazio' }, 'Sem mídia montada.'));
  // Videos play their light preview with its poster (signed in the same batch); the final file
  // only when the preview is missing, and always behind "Ver em qualidade final".
  const previas = i.arquivos.map(caminhosDePrevia);
  const caminhos = [...i.arquivos, ...previas.flatMap((p) => (p ? [p.video, p.capa] : []))];
  const { data, error } = await db.storage.from('lotes').createSignedUrls(caminhos, 3600);
  if (!caixa.isConnected) return; // the drawer moved on meanwhile
  if (error) {
    console.error(error);
    return caixa.replaceChildren(el('p', { class: 'vazio' }, 'Não foi possível abrir a prévia.'));
  }
  const url = new Map(data.map((f) => [f.path, f.error ? null : f.signedUrl]));
  const finais = [];
  caixa.replaceChildren(
    ...i.arquivos.map((c, k) => {
      const final = url.get(c);
      const previa = previas[k] && url.get(previas[k].video);
      if (!final && !previa) return el('p', { class: 'vazio midia' }, 'Arquivo não encontrado.');
      if (!/\.(mp4|mov|webm)$/i.test(c)) return el('img', { class: 'midia', src: final, alt: '', loading: 'lazy' });
      if (final) finais.push(final);
      const capa = previa && url.get(previas[k].capa);
      return el('video', {
        class: 'midia',
        src: previa || final,
        controls: '',
        playsinline: '',
        ...(capa ? { poster: capa, preload: 'none' } : { preload: 'metadata' }),
      });
    }),
  );
  for (const f of finais.reverse())
    caixa.after(el('a', { class: 'link qualidade', href: f, target: '_blank', rel: 'noopener' }, 'Ver em qualidade final'));
}

function blocoRede(i, l) {
  const m = estado.metricas.find((x) => x.publicacao_id === l.id)?.dados;
  const republicar = async () => {
    const r = await perguntar({
      titulo: `Republicar no ${REDE[l.rede]}?`,
      texto: 'Escolha o novo dia e hora.',
      botao: 'Republicar',
      campos: campoDiaHora(l.quando),
    });
    if (r && (await acao({ acao: 'republicar', publicacao_id: l.id, quando: quandoSP(r.dia, r.hora) }))) abrirItem(i.id);
  };
  return el(
    'div',
    { class: 'rede' },
    el(
      'div',
      { class: 'linha' },
      el('strong', {}, rotulo(REDE, l.rede)),
      el('span', { class: `pilula s-${l.estado === 'processando' ? 'agendado' : l.estado}` }, ESTADO_REDE[l.estado] ?? l.estado),
    ),
    l.estado === 'publicado'
      ? m
        ? el('dl', { class: 'numeros' }, ...Object.entries(NUMEROS).flatMap(([k, nome]) => [el('dt', {}, nome), el('dd', {}, num(m[k]))]))
        : el('p', { class: 'meta' }, 'Os números aparecem depois da primeira coleta.')
      : el('p', { class: 'meta' }, `${tituloDoDia(diaSP(l.quando))}, ${horaSP(l.quando)}`),
    (l.estado === 'falhou' || l.estado === 'pulado') && el('button', { type: 'button', class: 'secundario', onclick: republicar }, 'Republicar'),
  );
}

function abrirItem(id) {
  const g = $('gaveta');
  const i = estado.itens.find((x) => x.id === id);
  if (!i) return g.open && g.close();
  estado.aberto = id;
  const fixo = i.linhas.length > 0 && i.linhas.every((l) => l.estado === 'publicado'); // the server refuses edits
  const previa = el(
    'div',
    { class: `previa ${i.superficie}${i.arquivos?.length > 1 ? ' carrossel' : ''}` },
    el('p', { class: 'vazio' }, 'Carregando a prévia…'),
  );
  const legenda = el('textarea', { rows: '8', maxlength: '2200', 'aria-label': 'Legenda', class: 'legenda' });
  legenda.value = i.legenda ?? '';
  const [dia, hora] = campoDiaHora(i.quando, i.mes);
  for (const c of [legenda, ...dia.querySelectorAll('input'), ...hora.querySelectorAll('input')]) c.disabled = fixo;
  const salvar = async () => {
    const d = dia.querySelector('input').value;
    const h = hora.querySelector('input').value;
    if (!d || !h) return avisar(['Escolha o dia e a hora.'], true);
    const corpos = [];
    if (legenda.value !== (i.legenda ?? '')) corpos.push({ acao: 'legenda', id: i.id, legenda: legenda.value });
    if (d !== diaSP(i.quando) || h !== horaSP(i.quando)) corpos.push({ acao: 'quando', id: i.id, quando: quandoSP(d, h) });
    if (!corpos.length) return avisar(['Nada mudou.']);
    if (await acao(...corpos)) abrirItem(i.id);
  };
  const decidir = async (corpo) => (await acao(corpo)) && g.close();
  const comentario = el('textarea', {
    rows: '2',
    name: 'comentario',
    required: '',
    placeholder: 'O que precisa mudar?',
    'aria-label': 'Comentário do ajuste',
  });
  const pedirAjuste = (ev) => {
    ev.preventDefault();
    if (!comentario.value.trim()) return avisar(['Escreva o que precisa mudar.'], true);
    decidir({ acao: 'ajuste', id: i.id, comentario: comentario.value.trim() });
  };
  const semana = i.superficie === 'story' && aprovaveis(storiesDaSemana(diaSP(i.quando)), new Date()).length;

  g.replaceChildren(
    el(
      'div',
      { class: 'gaveta-corpo' },
      el(
        'header',
        { class: 'gaveta-topo' },
        el(
          'div',
          {},
          el('h2', {}, rotulo(KIND, i.kind)),
          el('p', { class: 'meta' }, `${tituloDoDia(diaSP(i.quando))}, ${horaSP(i.quando)} · ${rotulo(PILAR, i.pilar)} · Tom ${i.tom}`),
        ),
        el('span', { class: `pilula ${classe(i.situacao)}` }, i.situacao),
        el('button', { type: 'button', class: 'fechar', 'aria-label': 'Fechar', onclick: () => g.close() }, '×'),
      ),
      previa,
      i.arquivos?.length > 1 && el('p', { class: 'meta dica' }, `Deslize para ver as ${i.arquivos.length} lâminas.`),
      i.frase && el('p', { class: 'frase' }, i.frase),
      i.aprovacao === 'ajuste' && i.comentario && el('p', { class: 'aviso' }, `Ajuste pedido: ${i.comentario}`),
      i.montagem === 'falhou' && el('p', { class: 'aviso' }, 'A montagem deste item falhou.'),
      !fixo &&
        el(
          'section',
          { class: 'bloco' },
          el('h3', {}, 'Decidir'),
          el(
            'div',
            { class: 'botoes' },
            i.aprovacao !== 'aprovado' &&
              el('button', { type: 'button', class: 'primario', onclick: () => decidir({ acao: 'aprovar', ids: [i.id] }) }, 'Aprovar'),
            i.aprovacao !== 'recusado' &&
              el('button', { type: 'button', class: 'secundario', onclick: () => decidir({ acao: 'recusar', ids: [i.id] }) }, 'Recusar'),
          ),
          semana > 0 &&
            el(
              'button',
              { type: 'button', class: 'link', onclick: () => aprovarSemana(diaSP(i.quando)) },
              `Aprovar todos os stories da semana (${semana})`,
            ),
          el('form', { class: 'ajuste', onsubmit: pedirAjuste }, comentario, el('button', { type: 'submit', class: 'secundario' }, 'Pedir ajuste')),
        ),
      el(
        'section',
        { class: 'bloco' },
        el('h3', {}, i.superficie === 'feed' ? 'Legenda e horário' : 'Horário'),
        fixo && el('p', { class: 'meta' }, 'Já publicado: não muda mais.'),
        i.superficie === 'feed' && legenda,
        i.superficie === 'feed' && el('p', { class: 'meta contador' }, `${legenda.value.length}/2200`),
        el('div', { class: 'quando' }, dia, hora),
        !fixo && el('button', { type: 'button', class: 'primario', onclick: salvar }, 'Salvar'),
      ),
      el(
        'section',
        { class: 'bloco' },
        el('h3', {}, 'Nas redes'),
        ...(i.linhas.length
          ? [...i.linhas].sort((a, b) => b.rede.localeCompare(a.rede)).map((l) => blocoRede(i, l)) // Instagram first
          : [el('p', { class: 'meta' }, 'Vai para o Instagram e o Facebook quando for aprovado.')]),
      ),
    ),
  );
  legenda.addEventListener('input', () => (g.querySelector('.contador').textContent = `${legenda.value.length}/2200`));
  if (!toast.hidden) g.append(toast); // the re-render above took it out
  if (!g.open) g.showModal();
  carregarPrevia(i, previa);
}

// --- Calendar drag -------------------------------------------------------------------------------
// Pointer Events for mouse and touch. Touch starts after a ~350 ms press so a normal swipe still
// scrolls; once dragging, touchmove is cancelled so the page holds still. Mouse starts after 5 px.

let arrasto = null; // { item, chip, id, x0, y0, x, y, ativo, timer, fantasma, alvo }
let engolirCliqueAte = 0;

function pegar(ev, item) {
  if (ev.button > 0 || !ev.isPrimary) return;
  cancelar(); // a lost pointerup must not leave the last ghost behind
  arrasto = { item, chip: ev.currentTarget, id: ev.pointerId, x0: ev.clientX, y0: ev.clientY, x: ev.clientX, y: ev.clientY, ativo: false };
  if (ev.pointerType !== 'mouse') arrasto.timer = setTimeout(() => comecar(arrasto.x, arrasto.y), 350);
}

function comecar(x, y) {
  arrasto.ativo = true;
  arrasto.fantasma = el(
    'span',
    { class: `${arrasto.chip.className} fantasma`, 'aria-hidden': 'true' },
    ...[...arrasto.chip.childNodes].map((n) => n.cloneNode(true)),
  );
  document.body.append(arrasto.fantasma);
  document.body.classList.add('arrastando');
  navigator.vibrate?.(15);
  mexer(x, y);
}

function mexer(x, y) {
  const a = arrasto;
  if (!a.ativo) {
    const longe = Math.hypot(x - a.x0, y - a.y0);
    if (a.timer) {
      a.x = x;
      a.y = y;
      if (longe > 8) cancelar(); // a swipe: let the page scroll
    } else if (longe > 5) comecar(x, y);
    return;
  }
  a.fantasma.style.transform = `translate(${x}px, ${y}px)`;
  const alvo = document.elementFromPoint(x, y)?.closest('.dia') ?? null;
  if (alvo !== a.alvo) {
    a.alvo?.classList.remove('alvo');
    alvo?.classList.add('alvo');
    a.alvo = alvo;
  }
}

function cancelar() {
  if (!arrasto) return;
  clearTimeout(arrasto.timer);
  arrasto.fantasma?.remove();
  arrasto.alvo?.classList.remove('alvo');
  document.body.classList.remove('arrastando');
  arrasto = null;
}

async function soltar() {
  const a = arrasto;
  cancelar();
  if (!a?.ativo) return;
  engolirCliqueAte = Date.now() + 400; // the pointerup's click would select the day under it
  const dia = a.alvo?.dataset.dia;
  if (dia === diaSP(a.item.quando)) return;
  const novo = dia && novoQuandoAoSoltar(a.item, dia);
  if (!novo) return avisar([`Solte num dia de ${nomeDoMes(a.item.mes)}. O item não mudou.`], true);
  if (!(await acao({ acao: 'quando', id: a.item.id, quando: novo }))) return;
  estado.dia = dia; // show the day it moved to
  render();
}

// --- Views ---------------------------------------------------------------------------------------

function renderCalendario(itens) {
  const porDia = agruparPorDia(itens);
  const hoje = diaSP(new Date().toISOString());
  if (estado.dia?.slice(0, 7) !== estado.mes) estado.dia = hoje.startsWith(estado.mes) ? hoje : ([...porDia.keys()][0] ?? `${estado.mes}-01`);
  const celula = (dia) => {
    if (!dia) return el('div', { class: 'dia fora' });
    const doDia = porDia.get(dia) ?? [];
    const marcas = `${dia === estado.dia ? ' sel' : ''}${dia === hoje ? ' hoje' : ''}`;
    return el(
      'button',
      {
        type: 'button',
        class: `dia${marcas}`,
        dataset: { dia },
        'aria-label': `${tituloDoDia(dia)}, ${plural(doDia.length, 'item', 'itens')}`,
        onclick: () => ((estado.dia = dia), render()),
      },
      el('span', { class: 'num' }, String(Number(dia.slice(8)))),
      ...doDia.map(chip),
    );
  };
  const doDia = porDia.get(estado.dia) ?? [];
  const semana = aprovaveis(storiesDaSemana(estado.dia), new Date()).length;
  $('aba-calendario').replaceChildren(
    ...vivos(
      el('div', { class: 'grade' }, ...SEMANA.map((d) => el('div', { class: 'sem' }, d)), ...gradeDoMes(estado.mes).flat().map(celula)),
      el(
        'div',
        { class: 'legenda' },
        ...SITUACOES.map((s) => el('span', {}, el('i', { class: classe(s) }), s)),
        el('span', { class: 'dica' }, 'Segure e arraste um item para outro dia.'),
      ),
      el('h3', { class: 'dia-titulo' }, tituloDoDia(estado.dia)),
      semana > 0 &&
        el(
          'button',
          { type: 'button', class: 'secundario semana', onclick: () => aprovarSemana(estado.dia) },
          `Aprovar todos os stories da semana (${semana})`,
        ),
      doDia.length ? el('div', { class: 'cartoes' }, ...doDia.map(cartao)) : el('p', { class: 'vazio' }, 'Nada neste dia.'),
    ),
  );
}

function renderLista(itens) {
  const porDia = agruparPorDia(itens);
  $('aba-lista').replaceChildren(
    ...(porDia.size
      ? [...porDia].map(([dia, doDia]) => el('div', { class: 'grupo' }, el('h3', { class: 'dia-titulo' }, tituloDoDia(dia)), el('div', { class: 'cartoes' }, ...doDia.map(cartao))))
      : [el('p', { class: 'vazio' }, estado.itens.length ? 'Nenhum item com esses filtros.' : 'Nenhum item neste mês.')]),
  );
}

function renderDesempenho() {
  const r = resumo(estado.publicacoes, estado.metricas);
  if (!r.posts) return $('aba-desempenho').replaceChildren(el('p', { class: 'vazio' }, 'Nada publicado neste mês ainda.'));
  const nome = (id) => {
    const i = estado.itens.find((x) => x.id === id);
    return i ? `${rotulo(KIND, i.kind)} · ${tituloDoDia(diaSP(i.quando))}` : id;
  };
  const posicao = (x) =>
    el(
      'li',
      {},
      el('button', { type: 'button', class: 'link', onclick: () => abrirItem(x.item_id) }, nome(x.item_id)),
      el('span', { class: 'meta' }, `${REDE[x.rede]} · ${num(x.alcance)} de alcance`),
    );
  const tabela = (titulo, grupos, mapa) =>
    el(
      'section',
      { class: 'bloco' },
      el('h3', {}, titulo),
      el(
        'div',
        { class: 'rolar' },
        el(
          'table',
          {},
          el(
            'thead',
            {},
            el(
              'tr',
              {},
              el('th', {}, ''),
              ...['Posts', 'Alcance', 'Por post', 'Curtidas', 'Salvos', 'Compart.'].map((c) => el('th', { scope: 'col' }, c)),
            ),
          ),
          el(
            'tbody',
            {},
            ...grupos.map((g) =>
              el(
                'tr',
                {},
                el('th', { scope: 'row' }, rotulo(mapa, g.chave)),
                ...[
                  g.posts,
                  g.numeros.alcance,
                  Math.round(g.numeros.alcance / g.posts),
                  g.numeros.curtidas,
                  g.numeros.salvamentos,
                  g.numeros.compartilhamentos,
                ].map((n) => el('td', {}, num(n))),
              ),
            ),
          ),
        ),
      ),
    );
  $('aba-desempenho').replaceChildren(
    ...vivos(
      el(
        'dl',
        { class: 'totais' },
        el('div', {}, el('dt', {}, 'Publicações'), el('dd', {}, num(r.posts))),
        ...Object.entries(NUMEROS).map(([k, n]) => el('div', {}, el('dt', {}, n), el('dd', {}, num(r.total[k])))),
      ),
      tabela('Tom A × Tom B', r.grupos.tom, { A: 'Tom A', B: 'Tom B' }),
      r.melhores.length > 0 &&
        el(
          'section',
          { class: 'bloco ranking' },
          el('div', {}, el('h3', {}, 'Mais alcance (feed)'), el('ol', {}, ...r.melhores.map(posicao))),
          r.piores.length > 0 && el('div', {}, el('h3', {}, 'Menos alcance (feed)'), el('ol', {}, ...r.piores.map(posicao))),
        ),
      tabela('Por formato', r.grupos.formato, KIND),
      tabela('Por pilar', r.grupos.pilar, PILAR),
      tabela('Por rede', r.grupos.rede, REDE),
    ),
  );
}

function trocarMes(delta) {
  estado.mes = mesVizinho(estado.mes, delta);
  carregarMes();
}

function escolherAba(aba) {
  estado.aba = aba;
  render();
}

function ligar() {
  $('form-email').addEventListener('submit', enviarCodigo);
  $('form-codigo').addEventListener('submit', conferirCodigo);
  $('trocar-email').addEventListener('click', () => mostrarEntrar());
  $('mes-ant').addEventListener('click', () => trocarMes(-1));
  $('mes-prox').addEventListener('click', () => trocarMes(1));
  $('pausa').addEventListener('click', trocarPausa);
  const abas = [...document.querySelectorAll('[role=tab]')];
  for (const b of abas) b.addEventListener('click', () => escolherAba(b.dataset.aba));
  // Arrow keys move between tabs (WAI-ARIA tabs pattern, automatic activation).
  $('abas').addEventListener('keydown', (ev) => {
    const k = abas.indexOf(document.activeElement);
    const para = { ArrowRight: k + 1, ArrowLeft: k - 1, Home: 0, End: abas.length - 1 }[ev.key];
    if (k < 0 || para === undefined) return;
    ev.preventDefault();
    const b = abas[(para + abas.length) % abas.length];
    b.focus();
    escolherAba(b.dataset.aba);
  });
  // A toast shown inside a dialog (see avisar) moves to what is still open once that dialog closes.
  $('pergunta').addEventListener('close', colocarToast);
  $('gaveta').addEventListener('close', () => {
    colocarToast();
    estado.aberto = null;
    $('gaveta').replaceChildren(); // stops a playing video
  });
  $('gaveta').addEventListener('click', (ev) => ev.target === $('gaveta') && $('gaveta').close()); // backdrop
  document.addEventListener('pointermove', (ev) => arrasto && ev.pointerId === arrasto.id && mexer(ev.clientX, ev.clientY));
  document.addEventListener('pointerup', (ev) => arrasto && ev.pointerId === arrasto.id && soltar());
  document.addEventListener('pointercancel', (ev) => arrasto && ev.pointerId === arrasto.id && cancelar());
  document.addEventListener('touchmove', (ev) => arrasto?.ativo && ev.preventDefault(), { passive: false });
  document.addEventListener('contextmenu', (ev) => arrasto && ev.preventDefault());
  document.addEventListener('click', (ev) => Date.now() < engolirCliqueAte && (ev.preventDefault(), ev.stopPropagation()), true);
  $('sair').addEventListener('click', async () => {
    await db.auth.signOut();
    mostrarEntrar();
  });
}

async function iniciar() {
  ligar();
  if (DEMO) {
    $('faixa-demo').hidden = false;
    $('sair').hidden = true;
    return abrirPainel();
  }
  db = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  const { data } = await db.auth.getSession();
  if (data.session) await abrirPainel();
  else mostrarEntrar();
}

iniciar();
