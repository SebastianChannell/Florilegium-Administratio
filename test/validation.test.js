import test from 'node:test';
import assert from 'node:assert/strict';
import {validateBookInput,verifyAccess} from '../src/index.js';
import { webcrypto } from 'node:crypto';
if(!globalThis.crypto) globalThis.crypto=webcrypto;
const ID='12345678-1234-1234-1234-123456789abc';
function payload() {return {expected_updated_at:'2026-11-12T20:00:00Z',author_ids:[ID],classification_ids:[ID],book:{
  title:'Test title',status:'Draft',subjects:['Theology'],language:'English',original_language:null,edition_year:'1908',publisher:null,source:null,date_added:null,pages:100,cover_url:null,cover_page:null,pdf_available:true,searchable_text:null,ocr:false,notes:null,
}};}
test('accepts a complete validated edit',()=>{assert.equal(validateBookInput(payload()).book.title,'Test title');});
test('rejects arbitrary fields and missing fields',()=>{const x=payload();x.book.r2_key='pdfs/private.pdf';assert.throws(()=>validateBookInput(x),/Incorrect/);delete x.book.r2_key;delete x.book.title;assert.throws(()=>validateBookInput(x),/Incorrect/);});
test('rejects invalid relations and duplicate IDs',()=>{const x=payload();x.author_ids.push(ID);assert.throws(()=>validateBookInput(x),/author_ids/);});
test('rejects invalid published state, pages and empty title',()=>{const x=payload();x.book.status='Private';assert.throws(()=>validateBookInput(x),/publication/);x.book.status='Draft';x.book.pages=-1;assert.throws(()=>validateBookInput(x),/page count/);x.book.pages=1;x.book.title='  ';assert.throws(()=>validateBookInput(x),/title/);});
test('Cloudflare Access API fails closed without credentials or token',async()=>{
  const req=new Request('https://admin.example.com/api/catalog');
  assert.deepEqual(await verifyAccess(req,{}),{ok:false,reason:'config'});
  assert.deepEqual(await verifyAccess(req,{ACCESS_TEAM_DOMAIN:'test.cloudflareaccess.com',ACCESS_AUD:'example',ADMIN_EMAILS:'a@example.org'}),{ok:false,reason:'auth'});
});
test('Access verifies signature, issuer, audience and email',async()=>{
  const {privateKey,publicKey}=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
  const jwk=await crypto.subtle.exportKey('jwk',publicKey);jwk.kid='unit-test-kid';jwk.alg='RS256';
  const orig=globalThis.fetch;globalThis.fetch=async()=>new Response(JSON.stringify({keys:[jwk]}),{status:200});
  try{
    const base64url=bytes=>Buffer.from(bytes).toString('base64url');
    const head=base64url(JSON.stringify({alg:'RS256',kid:'unit-test-kid'}));
    const body=base64url(JSON.stringify({iss:'https://unit-test.cloudflareaccess.com',aud:'abc',email:'owner@example.com',exp:Math.floor(Date.now()/1000)+60}));
    const signed=`${head}.${body}`;
    const sig=base64url(await crypto.subtle.sign({name:'RSASSA-PKCS1-v1_5'},privateKey,new TextEncoder().encode(signed)));
    const req=new Request('https://admin.example.org/api/catalog',{headers:{'Cf-Access-Jwt-Assertion':`${signed}.${sig}`}});
    const env={ACCESS_TEAM_DOMAIN:'unit-test.cloudflareaccess.com',ACCESS_AUD:'abc',ADMIN_EMAILS:'owner@example.com'};
    assert.equal((await verifyAccess(req,env)).ok,true);
    assert.equal((await verifyAccess(req,{...env,ADMIN_EMAILS:'other@example.com'})).ok,false);
    assert.equal((await verifyAccess(req,{...env,ACCESS_AUD:'wrong'})).ok,false);
    assert.equal((await verifyAccess(new Request(req.url,{headers:{'Cf-Access-Jwt-Assertion':`${signed}.${sig.slice(0,-2)}xx`}}),env)).ok,false);
  }finally{globalThis.fetch=orig;}
});
