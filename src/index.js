/**
 * Private administrative API for Librarium.
 * All /api/* requests fail closed until Cloudflare Access JWT verification,
 * an explicit email allowlist, and the server-only Supabase secret are configured.
 * No privileged keys or draft metadata are shipped to static browser assets.
 */

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

const BOOK_FIELDS = [
  'id', 'title', 'slug', 'status', 'subjects', 'language', 'original_language',
  'edition_year', 'publisher', 'source', 'date_added', 'pages', 'r2_key',
  'cover_url', 'cover_page', 'pdf_available', 'searchable_text', 'ocr',
  'notes', 'updated_at', 'ingest_status', 'ingest_message',
];
const EDITABLE_FIELDS = [
  'title', 'status', 'subjects', 'language', 'original_language',
  'edition_year', 'publisher', 'source', 'date_added', 'pages',
  'cover_url', 'cover_page', 'pdf_available', 'searchable_text', 'ocr', 'notes',
];

function json(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: JSON_HEADERS });
}
function decodeBase64url(part) {
  const base64 = part.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
  return Uint8Array.from(atob(padded), ch => ch.charCodeAt(0));
}
function decodeSegment(part) {
  return JSON.parse(new TextDecoder().decode(decodeBase64url(part)));
}
function accessDomain(value) {
  const v = String(value || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/$/, '');
  return /^[-a-z0-9]+\.cloudflareaccess\.com$/.test(v) ? v : null;
}
let cachedCerts = null;
let cachedCertsExpiry = 0;
async function getAccessCerts(teamDomain) {
  const now = Date.now();
  if (cachedCerts && cachedCerts.domain === teamDomain && now < cachedCertsExpiry) return cachedCerts.keys;
  const res = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`, {headers:{Accept:'application/json'}});
  if (!res.ok) throw new Error('Access certificate retrieval failed.');
  const data = await res.json();
  if (!Array.isArray(data.keys)) throw new Error('Access certificates missing.');
  cachedCerts = {domain:teamDomain, keys:data.keys};
  cachedCertsExpiry = now + 5 * 60 * 1000;
  return data.keys;
}

/** Cryptographically verifies Access signing key, expiry, audience and issuer. */
export async function verifyAccess(request, env) {
  const domain = accessDomain(env.ACCESS_TEAM_DOMAIN);
  const audience = String(env.ACCESS_AUD || '').trim();
  const emails = String(env.ADMIN_EMAILS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  if (!domain || !audience || !emails.length) return {ok:false,reason:'config'};
  const token = request.headers.get('Cf-Access-Jwt-Assertion') || '';
  const segments = token.split('.');
  if (segments.length !== 3 || token.length > 16384) return {ok:false,reason:'auth'};
  try {
    const [encodedHeader, encodedBody, signature] = segments;
    const header = decodeSegment(encodedHeader);
    const payload = decodeSegment(encodedBody);
    if (header.alg !== 'RS256' || typeof header.kid !== 'string') return {ok:false,reason:'auth'};
    const keys = await getAccessCerts(domain);
    const jwk = keys.find(k => k.kid === header.kid && k.kty === 'RSA');
    if (!jwk) return {ok:false,reason:'auth'};
    const key = await crypto.subtle.importKey('jwk', jwk, {name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'}, false, ['verify']);
    const signed = new TextEncoder().encode(`${encodedHeader}.${encodedBody}`);
    const valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, decodeBase64url(signature), signed);
    if (!valid) return {ok:false,reason:'auth'};
    const now = Math.floor(Date.now() / 1000);
    const expectedIssuer = `https://${domain}`;
    const validAudience = Array.isArray(payload.aud) ? payload.aud.includes(audience) : payload.aud === audience;
    if (payload.iss !== expectedIssuer || !validAudience || typeof payload.exp !== 'number' || payload.exp <= now ||
        (typeof payload.nbf === 'number' && payload.nbf > now) ||
        !emails.includes(String(payload.email || '').trim().toLowerCase())) return {ok:false,reason:'auth'};
    return {ok:true,email:payload.email};
  } catch (error) {
    console.warn('Access verification rejected a request:', error instanceof Error ? error.message : 'unknown');
    return {ok:false,reason:'auth'};
  }
}

function supabaseBase(env) {
  const url = new URL(env.SUPABASE_URL || '');
  if (url.protocol !== 'https:' || !/^[-a-z0-9]+\.supabase\.co$/i.test(url.hostname) || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Supabase URL is invalid.');
  }
  if (!String(env.SUPABASE_SECRET_KEY || '').startsWith('sb_secret_')) throw new Error('Supabase secret is not configured.');
  return url.origin;
}
async function sbRequest(env, path, {method='GET',query={},data} = {}) {
  const url = new URL(`${supabaseBase(env)}/rest/v1/${path}`);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  const response = await fetch(url, {
    method,
    headers:{'apikey':env.SUPABASE_SECRET_KEY,'Content-Type':'application/json','Accept':'application/json',...(method==='POST'?{'Prefer':'return=representation'}:{})},
    body:data===undefined?undefined:JSON.stringify(data),
  });
  if (!response.ok) {
    // Do not echo PostgREST diagnostic bodies to the browser.
    const detail = (await response.text()).slice(0,1000);
    console.error('Supabase',path,'HTTP',response.status,detail.slice(0,250));
    let code = '';
    try { code = String(JSON.parse(detail).code || ''); } catch {}
    const err = new Error(code === 'P0001' ? 'conflict' : code === '23503' ? 'Invalid author or classification ID.' : code === '22023' ? 'Invalid database fields.' : 'Database request failed.');
    err.httpStatus = response.status; throw err;
  }
  return response.status === 204 ? null : response.json();
}
async function readAll(env,table,select,sort='id.asc') {
  const out=[];
  for (let offset=0;offset<20000;offset+=500) {
    const batch=await sbRequest(env,table,{query:{select,order:sort,limit:'500',offset:String(offset)}});
    if (!Array.isArray(batch)) throw new Error('Unexpected database response.');
    out.push(...batch);
    if (batch.length<500) return out;
  }
  throw new Error('Catalog unexpectedly large.');
}
async function getCatalog(env) {
  const [books, authors, classifications, book_authors, book_classifications] = await Promise.all([
    readAll(env,'books',BOOK_FIELDS.join(','),'title.asc'),
    readAll(env,'authors','id,name,sort_name,honorific,religious_order','name.asc'),
    readAll(env,'classifications','id,class,description','class.asc'),
    readAll(env,'book_authors','book_id,author_id,sort_order','sort_order.asc'),
    readAll(env,'book_classifications','book_id,classification_id,sort_order','sort_order.asc'),
  ]);
  return {books,authors,classifications,book_authors,book_classifications};
}
function nonemptyText(v,max) {return typeof v==='string' && v.trim().length>0 && v.trim().length<=max;}
function nullableText(v,max) {return v===null || (typeof v==='string' && v.length<=max);}
const uuidPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function validateBookInput(payload) {
  if (!payload || typeof payload!=='object' || Array.isArray(payload)) throw new Error('Invalid request.');
  const b=payload.book;
  if (!b || typeof b!=='object' || Array.isArray(b) || Object.keys(b).length!==EDITABLE_FIELDS.length ||
      Object.keys(b).some(k=>!EDITABLE_FIELDS.includes(k))) throw new Error('Incorrect book fields.');
  if (!nonemptyText(b.title,1200)) throw new Error('A book title is required.');
  if (!['Draft','Published'].includes(b.status)) throw new Error('Invalid publication status.');
  for(const f of ['language','original_language','edition_year','publisher','source','cover_url','notes']) {
    if(!nullableText(b[f],f==='notes'?25000:2500)) throw new Error(`Invalid ${f}.`);
  }
  if (b.date_added!==null && !(typeof b.date_added==='string' && /^\d{4}-\d{2}-\d{2}$/.test(b.date_added))) throw new Error('Invalid date.');
  if(b.pages!==null && (!Number.isInteger(b.pages) || b.pages<0 || b.pages>10000000)) throw new Error('Invalid page count.');
  if(b.cover_page!==null && (!Number.isInteger(b.cover_page) || b.cover_page<1 || b.cover_page>10000000)) throw new Error('Invalid cover page.');
  if(!Array.isArray(b.subjects) || b.subjects.length>200 || b.subjects.some(x=>!nonemptyText(x,200))) throw new Error('Invalid subjects.');
  for(const f of ['pdf_available','searchable_text','ocr']) if(b[f]!==null && typeof b[f]!=='boolean') throw new Error(`Invalid ${f}.`);
  for(const f of ['author_ids','classification_ids']) {
    if(!Array.isArray(payload[f]) || payload[f].length>100 || payload[f].some(x=>typeof x!=='string' || !uuidPattern.test(x)) || new Set(payload[f]).size!==payload[f].length) throw new Error(`Invalid ${f}.`);
  }
  if(!nonemptyText(payload.expected_updated_at,80) || !Number.isFinite(Date.parse(payload.expected_updated_at))) throw new Error('Missing or invalid version.');
  return payload;
}
async function saveBook(env,id,payload) {
  return sbRequest(env,'rpc/admin_save_librarium_book',{method:'POST',data:{
    p_book_id:id,
    p_expected_updated_at:payload.expected_updated_at,
    p_book:payload.book,
    p_author_ids:payload.author_ids,
    p_classification_ids:payload.classification_ids,
  }});
}

export default {
  async fetch(request,env) {
    const url=new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    if (request.method==='OPTIONS') return json({error:'Method not allowed.'},405);
    const auth=await verifyAccess(request,env);
    if(!auth.ok) return json({error:auth.reason==='config'?'Administration login is not configured.':'Not authorized.'},auth.reason==='config'?503:403);
    if(!env.SUPABASE_SECRET_KEY) return json({error:'Supabase secret is not configured.'},503);
    if (url.pathname==='/api/catalog' && request.method==='GET') {
      try{return json(await getCatalog(env));}catch(e){console.error(e);return json({error:'Could not load catalog.'},503);}
    }
    const match=url.pathname.match(/^\/api\/books\/([0-9a-f-]{36})$/i);
    if (match && request.method==='PATCH' && uuidPattern.test(match[1])) {
      const origin=request.headers.get('Origin');
      if(!origin || origin!==url.origin || request.headers.get('X-Administratio-Request')!=='1') return json({error:'Request origin rejected.'},403);
      if(!(request.headers.get('Content-Type')||'').startsWith('application/json')) return json({error:'JSON required.'},415);
      try {
        const body=await request.text();
        if(body.length>40000) return json({error:'Request too large.'},413);
        const payload=validateBookInput(JSON.parse(body));
        const saved=await saveBook(env,match[1],payload);
        return json({book:saved});
      } catch(e) {
        const message=e instanceof Error?e.message:'Unknown error';
        if(/conflict|P0001|409/i.test(message)) return json({error:'This book was changed elsewhere. Reload before saving.'},409);
        if(/Invalid|Incorrect|title|status|version|fields|date|count|subjects|required/.test(message)) return json({error:message},400);
        console.error('Save failed:',message);
        return json({error:'Could not save book. Verify the database function is installed.'},503);
      }
    }
    return json({error:'Not found.'},404);
  }
};
