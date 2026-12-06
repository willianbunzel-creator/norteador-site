// Painel (Parte 3 spec, Tasks 6–7): the page's pure logic, no DOM and no network. Plain ES module
// because the page is static (GitHub Pages) and cannot import TS; Jest imports it from
// scripts/__tests__/painel-logica.test.ts, which also keeps KIND, PILAR and resumo identical to
// supabase/functions/_shared/publicar/relatorio.ts.

export const KIND = {
  reel_frase: 'Reel · frase',
  reel_palavra: 'Reel · palavra do dia',
  reel_pare_e_olhe: 'Reel · pare e olhe',
  reel_respiracao: 'Reel · respiração',
  reel_interativo: 'Reel · interativo',
  estatico: 'Estático',
  carrossel: 'Carrossel',
  story_frase: 'Frase do dia',
  story_post_feed: 'Post novo do feed',
  story_pare_e_olhe: 'Pare e olhe 15 s',
  story_respiracao: 'Respiração guiada',
  story_som: 'Som para desacelerar',
  story_palavra: 'Palavra do dia',
  story_fechar_semana: 'Fechar a semana',
  story_pensamento: 'Pensamento para a semana',
};

export const PILAR = {
  saude_mental: 'Saúde mental',
  saude_fisica: 'Saúde física',
  relacionamentos: 'Relacionamentos',
  espiritualidade: 'Espiritualidade',
  financas: 'Finanças',
  carreira: 'Carreira',
  lazer: 'Lazer',
};

export const REDE = { instagram: 'Instagram', facebook: 'Facebook' };
export const SITUACOES = ['Pendente', 'Aprovado', 'Agendado', 'Publicado', 'Recusado', 'Ajuste', 'Falhou', 'Pulado'];
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

// Unknown ids (a kind added later) show raw rather than vanish.
export const rotulo = (mapa, id) => mapa[id] ?? id;

// Same formatter as agenda.ts's diaSP: rows come back from the database in UTC, where the first 10
// characters can already be the next day in São Paulo.
const DIA_SP = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' });
const HORA_SP = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' });
export const diaSP = (iso) => DIA_SP.format(new Date(iso));
export const horaSP = (iso) => HORA_SP.format(new Date(iso));

const DA_REDE = { agendado: 'Agendado', processando: 'Agendado', publicado: 'Publicado', falhou: 'Falhou', pulado: 'Pulado' };
const GRAVIDADE = ['Publicado', 'Agendado', 'Pulado', 'Falhou'];

// Until approved, the painel's own state; after, each network has its own (publicacoes.estado) and
// the worst one wins, so a failure on either network is never hidden behind the other's success.
export function situacaoDoItem(item, linhas) {
  if (item.aprovacao === 'pendente') return 'Pendente';
  if (item.aprovacao === 'recusado') return 'Recusado';
  if (item.aprovacao === 'ajuste') return 'Ajuste';
  if (linhas.length === 0) return 'Aprovado';
  return linhas.map((l) => DA_REDE[l.estado]).reduce((a, b) => (GRAVIDADE.indexOf(b) > GRAVIDADE.indexOf(a) ? b : a));
}

// Weeks × 7 days, Monday first; 'AAAA-MM-DD' for the month's days (São Paulo calendar dates, so no
// time zone math), null for the padding before the 1st and after the last day.
export function gradeDoMes(mes) {
  const [ano, m] = mes.split('-').map(Number);
  const dias = new Date(Date.UTC(ano, m, 0)).getUTCDate();
  const antes = (new Date(Date.UTC(ano, m - 1, 1)).getUTCDay() + 6) % 7;
  const celulas = Array(antes).fill(null);
  for (let d = 1; d <= dias; d++) celulas.push(`${mes}-${String(d).padStart(2, '0')}`);
  while (celulas.length % 7) celulas.push(null);
  const semanas = [];
  for (let i = 0; i < celulas.length; i += 7) semanas.push(celulas.slice(i, i + 7));
  return semanas;
}

// Map of São Paulo day → its items by time, days in calendar order.
export function agruparPorDia(itens) {
  const dias = new Map();
  for (const i of [...itens].sort((a, b) => Date.parse(a.quando) - Date.parse(b.quando))) {
    const d = diaSP(i.quando);
    if (!dias.has(d)) dias.set(d, []);
    dias.get(d).push(i);
  }
  return dias;
}

// itens carry `linhas` (their publicacoes rows) and `situacao`. An empty filter matches all. With a
// rede, an item not queued yet still matches (it goes to both networks) and the situação compared
// is that network's alone.
export function filtrar(itens, filtros) {
  const { formato, pilar, tom, rede, situacao } = filtros;
  return itens.filter((i) => {
    if ((formato && i.kind !== formato) || (pilar && i.pilar !== pilar) || (tom && i.tom !== tom)) return false;
    const linhas = rede ? i.linhas.filter((l) => l.rede === rede) : i.linhas;
    if (rede && i.linhas.length > 0 && linhas.length === 0) return false;
    return !situacao || (rede ? situacaoDoItem(i, linhas) : i.situacao) === situacao;
  });
}

const CHAVES = ['alcance', 'visualizacoes', 'curtidas', 'comentarios', 'salvamentos', 'compartilhamentos', 'visitas_perfil', 'seguidores'];
const zerados = () => Object.fromEntries(CHAVES.map((c) => [c, 0]));
const somar = (a, b) => {
  for (const c of CHAVES) a[c] += b[c];
};

function agrupar(rows, ultimas, chave) {
  const grupos = new Map();
  for (const r of rows) {
    const k = chave(r);
    const g = grupos.get(k) ?? { chave: k, posts: 0, numeros: zerados() };
    g.posts++;
    somar(g.numeros, ultimas.get(r.id) ?? zerados());
    grupos.set(k, g);
  }
  return [...grupos.values()].sort((a, b) => a.chave.localeCompare(b.chave));
}

// relatorio.ts's resumoDoMes over the page's reads: linhas = the month's publicacoes rows,
// metricas = their painel_metricas rows. Unpolled rows count with zeros but are not ranked.
export function resumo(linhas, metricas) {
  const ultimas = new Map(metricas.map((m) => [m.publicacao_id, m.dados]));
  const publicados = linhas.filter((r) => r.estado === 'publicado');
  const total = zerados();
  for (const r of publicados) somar(total, ultimas.get(r.id) ?? zerados());
  const ranking = publicados
    .filter((r) => r.superficie === 'feed' && ultimas.has(r.id))
    .map((r) => ({ item_id: r.item_id, rede: r.rede, kind: r.kind, alcance: ultimas.get(r.id).alcance }))
    .sort((a, b) => b.alcance - a.alcance);
  return {
    posts: publicados.length,
    total,
    grupos: {
      formato: agrupar(publicados, ultimas, (r) => r.kind),
      tom: agrupar(publicados, ultimas, (r) => r.meta.tom),
      pilar: agrupar(publicados, ultimas, (r) => r.meta.pilar),
      rede: agrupar(publicados, ultimas, (r) => r.rede),
    },
    melhores: ranking.slice(0, 3),
    piores: ranking.slice(3).slice(-3).reverse(),
  };
}

export function mesVizinho(mes, delta) {
  const [ano, m] = mes.split('-').map(Number);
  const d = new Date(Date.UTC(ano, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function nomeDoMes(mes) {
  const [ano, m] = mes.split('-');
  return `${MESES[Number(m) - 1]} de ${ano}`;
}

// Calendar drop: the target São Paulo day at the item's São Paulo time. null = refuse locally (another
// month, which the server would refuse too, or the same day). São Paulo has had no daylight saving
// since 2019, so the offset is fixed.
export function novoQuandoAoSoltar(item, diaDestino) {
  if (diaDestino.slice(0, 7) !== item.mes || diaDestino === diaSP(item.quando)) return null;
  return `${diaDestino}T${horaSP(item.quando)}:00-03:00`;
}

// What a batch approval sends: the server skips the rest anyway, but naming them here keeps the
// count in the confirm dialog honest.
export const aprovaveis = (itens, agora) =>
  itens.filter((i) => i.aprovacao === 'pendente' && i.montagem === 'pronto' && Date.parse(i.quando) > agora.getTime());

// The Monday–Sunday row of the month grid holding dia, without the padding; [] if dia is not a
// day of its month (a stale selection must not throw).
export const semanaDe = (dia) => (gradeDoMes(dia.slice(0, 7)).find((s) => s.includes(dia)) ?? []).filter(Boolean);

// Revisão tab: São Paulo days in order; inside a day the feed post first, then the stories by time.
export function revisaoPorDia(itens) {
  const dias = agruparPorDia(itens);
  for (const doDia of dias.values()) doDia.sort((a, b) => (a.superficie === 'feed' ? 0 : 1) - (b.superficie === 'feed' ? 0 : 1));
  return dias;
}

// Why Aprovar cannot work for this item right now ('' = it can), with the server's own reasons:
// it refuses a time already past and skips media that is not ready.
export function bloqueioDeAprovar(item, agora) {
  if (item.montagem !== 'pronto' || !item.arquivos?.length) return 'Sem mídia pronta: aprovar não tem efeito.';
  if (Date.parse(item.quando) <= agora.getTime()) return 'O horário já passou. Mude a data antes de aprovar.';
  return '';
}

// Signed preview links last 1 h; one older than 50 min is signed again before it is used.
export const URL_VALE_MS = 50 * 60 * 1000;
export const urlFresca = (entrada, agora) => entrada != null && agora - entrada.em < URL_VALE_MS;

// The paths (once each) that still need a signed link: never signed, or signed too long ago.
export const aAssinar = (caminhos, cache, agora) => [...new Set(caminhos)].filter((c) => !urlFresca(cache.get(c), agora));

// The painel's light copy of a final video (montar.ts writes it to <mes>/previa/): a 360×640 mp4
// and its poster. null for anything that is not an mp4 (images have no preview).
export function caminhosDePrevia(arquivo) {
  const m = /^(.*\/)?([^/]+)\.mp4$/.exec(arquivo);
  if (!m) return null;
  const base = `${m[1] ?? ''}previa/${m[2]}`;
  return { video: `${base}.mp4`, capa: `${base}.jpg` };
}
