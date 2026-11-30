const $ = selector => document.querySelector(selector);
const main = $('#main-content');
const index = $('#book-index');
const searchBox = $('#search-input');
const count = $('#book-count');
let catalog = null;
let selectedId = null;
let expanded = new Set();
let authorSelection = [];
let unsaved = false;
let searchTerm = '';
let saving = false;

const esc = value => String(value ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const textOrEmpty = value => value == null ? '' : String(value);
const emptyOrNull = value => value.trim() === '' ? null : value.trim();
const idOrder = (items) => [...items].sort((a,b) => (a.sort_order ?? 0)-(b.sort_order ?? 0));
const byId = (items) => new Map(items.map(x => [x.id,x]));
const visibleNames = b => idOrder(catalog.book_authors.filter(a => a.book_id === b.id))
  .map(a => catalog.authors.find(v => v.id === a.author_id)?.name).filter(Boolean).join(', ');
const classIds = b => idOrder(catalog.book_classifications.filter(c => c.book_id === b.id)).map(c => c.classification_id);
const authorIds = b => idOrder(catalog.book_authors.filter(a => a.book_id === b.id)).map(a => a.author_id);
const collator = new Intl.Collator(undefined,{sensitivity:'base',numeric:true});

function showSidebar() {
  document.body.classList.add('sidebar-open');
  $('#browse-sidebar').inert = false;
  $('#browse-sidebar').setAttribute('aria-hidden','false');
  $('#sidebar-toggle').setAttribute('aria-expanded','true');
  $('#sidebar-close').focus();
}
function hideSidebar() {
  document.body.classList.remove('sidebar-open');
  $('#browse-sidebar').inert = true;
  $('#browse-sidebar').setAttribute('aria-hidden','true');
  $('#sidebar-toggle').setAttribute('aria-expanded','false');
  $('#sidebar-toggle').focus();
}
$('#sidebar-toggle').addEventListener('click',showSidebar);
$('#sidebar-close').addEventListener('click',hideSidebar);
$('#sidebar-backdrop').addEventListener('click',hideSidebar);
document.addEventListener('keydown',event=>{
  if(event.key==='Escape' && document.body.classList.contains('sidebar-open'))hideSidebar();
});
searchBox.addEventListener('input',event=>{searchTerm=event.target.value.trim().toLocaleLowerCase();renderIndex();});

async function getCatalog() {
  const response = await fetch('/api/catalog', {cache:'no-store',credentials:'same-origin'});
  const data = await response.json();
  if(!response.ok) throw new Error(data.error || `Could not load catalog (HTTP ${response.status}).`);
  if(!Array.isArray(data.books)||!Array.isArray(data.authors)||!Array.isArray(data.classifications)||!Array.isArray(data.book_authors)||!Array.isArray(data.book_classifications)) throw new Error('Incomplete catalog response.');
  return data;
}
async function refresh() {
  catalog = await getCatalog();
  catalog.books.sort((a,b)=>collator.compare(a.title||'',b.title||''));
  renderIndex();
  renderBook();
}
function groupData() {
  if(!catalog)return [];
  const groups = catalog.classifications.slice().sort((a,b)=>collator.compare(a.class,b.class))
    .map(c=>({id:c.id,title:c.class,books:catalog.books.filter(b=>classIds(b).includes(c.id))}));
  const assigned = new Set(catalog.book_classifications.map(x=>x.book_id));
  const unclassified = catalog.books.filter(b=>!assigned.has(b.id));
  if(unclassified.length) groups.push({id:'unclassified',title:'Unclassified',books:unclassified});
  return groups;
}
function renderIndex() {
  if(!catalog) {index.textContent='';return;}
  count.textContent=`${catalog.books.length} books`;
  const groups = groupData();
  const matches = b => !searchTerm || `${b.title||''} ${visibleNames(b)}`.toLocaleLowerCase().includes(searchTerm);
  let shown = 0;
  index.innerHTML=groups.map(g=>{
    const books=g.books.filter(matches);
    if(searchTerm&&!books.length) return '';
    shown += books.length;
    const open=searchTerm ? true : expanded.has(g.id);
    return `<div class="category-group ${open?'open':''}">
      <button class="category-head" type="button" data-category="${esc(g.id)}" aria-expanded="${open}">
        <span class="category-name">${esc(g.title)}</span><span class="category-count">${books.length}</span><span class="category-chevron" aria-hidden="true">›</span>
      </button>
      ${open ? `<ul class="book-list">${books.map(b=>`<li><button type="button" class="book-link ${selectedId===b.id?'active':''}" data-book="${esc(b.id)}">${esc(b.title||'Untitled')}</button></li>`).join('')}</ul>` : ''}
    </div>`;
  }).join('');
  if(searchTerm)count.textContent=`${shown} matching entries`;
  if(!index.innerHTML) index.innerHTML='<p class="empty">No matching books.</p>';
}
index.addEventListener('click',event=>{
  const category=event.target.closest('[data-category]');
  if(category){
    const id=category.dataset.category;
    if(expanded.has(id))expanded.delete(id);else expanded.add(id);
    if(searchTerm){searchBox.value='';searchTerm='';}
    renderIndex();return;
  }
  const book=event.target.closest('[data-book]');
  if(!book)return;
  if(unsaved && !window.confirm('Discard unsaved changes to this book?'))return;
  selectedId=book.dataset.book;
  authorSelection=authorIds(catalog.books.find(b=>b.id===selectedId));
  unsaved=false;
  history.replaceState(null,'',`#book=${encodeURIComponent(selectedId)}`);
  hideSidebar();renderIndex();renderBook();
  main.focus();
});
function valueField(label,name,value,opts={}) {
  const type=opts.type||'text';
  return `<div class="form-field"><label for="f-${esc(name)}">${label}</label><input id="f-${esc(name)}" name="${esc(name)}" type="${esc(type)}" value="${esc(textOrEmpty(value))}" ${opts.min!=null?`min="${opts.min}"`:''}></div>`;
}
function boolField(label,name,value) {
  const options=[['','Unspecified'],['true','Yes'],['false','No']];
  return `<div class="form-field"><label for="f-${name}">${esc(label)}</label><select id="f-${name}" name="${name}">${options.map(([v,l])=>`<option value="${v}" ${String(value)===(v||'null')?'selected':''}>${l}</option>`).join('')}</select></div>`;
}
function renderAuthors() {
  const slot=$('#selected-authors');if(!slot||!catalog)return;
  const authors=byId(catalog.authors);
  slot.innerHTML=authorSelection.map(id=>`<span class="author-token">${esc(authors.get(id)?.name || id)} <button type="button" data-remove-author="${esc(id)}" aria-label="Remove ${esc(authors.get(id)?.name || 'author')}">×</button></span>`).join('') || '<span class="result-count">No author assigned</span>';
  const picker=$('#author-picker');
  picker.innerHTML='<option value="">Select existing author…</option>'+catalog.authors.filter(a=>!authorSelection.includes(a.id)).sort((a,b)=>collator.compare(a.name,b.name)).map(a=>`<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('');
}
function renderBook() {
  if(!catalog)return;
  const book=catalog.books.find(b=>b.id===selectedId);
  if(!book) {main.innerHTML='<p class="empty">Select a book from the index to edit its metadata.</p>';return;}
  const classes=classIds(book);
  const pdf=book.r2_key && /^pdfs\/[a-zA-Z0-9_./()\- %]+\.pdf$/i.test(book.r2_key)
    ? 'https://assets.sacrumflorilegium.com/' + book.r2_key.split('/').map(encodeURIComponent).join('/') : '';
  main.innerHTML=`
    <button class="reader-back" type="button" id="back-index">← Book index</button>
    <h1 class="reader-title">${esc(book.title||'Untitled')}</h1>
    <p class="reader-sub">Book metadata</p>
    <form class="form" id="edit-form">
      ${valueField('Title','title',book.title)}
      <div class="form-field"><label>Authors</label><div class="author-selected" id="selected-authors"></div>
        <div class="author-picker"><label class="sr-only" for="author-picker">Add author</label><select class="picker" id="author-picker"></select><button class="small-button" type="button" id="add-author">Add</button></div>
      </div>
      <fieldset class="form-field" style="border:0;padding:0"><legend class="form-legend">Classifications</legend><div class="check-list">
        ${catalog.classifications.map(c=>`<label><input type="checkbox" name="classifications" value="${esc(c.id)}" ${classes.includes(c.id)?'checked':''}> ${esc(c.class)}</label>`).join('')}
      </div></fieldset>
      <div class="form-field"><label for="f-status">Publication status</label><select id="f-status" name="status"><option value="Draft" ${book.status==='Draft'?'selected':''}>Draft</option><option value="Published" ${book.status==='Published'?'selected':''}>Published</option></select></div>
      <div class="form-row">${valueField('Language','language',book.language)}${valueField('Edition year','edition_year',book.edition_year)}</div>
      <details class="form-details"><summary>Additional metadata</summary>
        ${valueField('Original language','original_language',book.original_language)}
        ${valueField('Publisher','publisher',book.publisher)}
        ${valueField('Source','source',book.source)}
        <div class="form-row">${valueField('Date added','date_added',book.date_added,{type:'date'})}${valueField('Pages','pages',book.pages,{type:'number',min:0})}</div>
        <div class="form-field"><label for="f-subjects">Subjects (one per line)</label><textarea id="f-subjects" name="subjects">${esc((book.subjects||[]).join('\n'))}</textarea></div>
        ${valueField('Cover URL','cover_url',book.cover_url)}
        <div class="form-row">${valueField('Cover page','cover_page',book.cover_page,{type:'number',min:1})}${boolField('PDF available','pdf_available',book.pdf_available)}</div>
        <div class="form-row">${boolField('Searchable text','searchable_text',book.searchable_text)}${boolField('OCR','ocr',book.ocr)}</div>
        <div class="form-field"><label for="f-notes">Notes</label><textarea id="f-notes" name="notes">${esc(book.notes)}</textarea></div>
        <div class="form-field"><label>R2 file key (read only)</label><div class="read-only">${esc(book.r2_key||'Not assigned')}</div></div>
        <div class="form-field"><label>Slug (read only)</label><div class="read-only">${esc(book.slug||'Not assigned')}</div></div>
        ${pdf?`<p class="result-count"><a href="${esc(pdf)}" target="_blank" rel="noopener noreferrer">Open PDF</a></p>`:''}
      </details>
      <div class="form-actions"><button type="submit" class="save-button" id="save-button">Save changes</button><button type="button" class="small-button" id="reset-form">Discard changes</button></div>
      <p class="form-status" id="form-status" role="status" aria-live="polite"></p>
    </form>`;
  renderAuthors();
  $('#back-index').addEventListener('click',showSidebar);
  $('#add-author').addEventListener('click',()=>{
    const val=$('#author-picker').value;
    if(val&&!authorSelection.includes(val)){authorSelection.push(val);unsaved=true;renderAuthors();}
  });
  $('#selected-authors').addEventListener('click',event=>{
    const button=event.target.closest('[data-remove-author]');if(button){authorSelection=authorSelection.filter(id=>id!==button.dataset.removeAuthor);unsaved=true;renderAuthors();}
  });
  $('#reset-form').addEventListener('click',()=>{authorSelection=authorIds(book);unsaved=false;renderBook();});
  $('#edit-form').addEventListener('input',()=>{unsaved=true;});
  $('#edit-form').addEventListener('change',()=>{unsaved=true;});
  $('#edit-form').addEventListener('submit',event=>submitBook(event,book));
}
function parseNumber(v) {return v===''?null:Number(v);}
function parseBool(v) {return v===''?null:v==='true';}
function setStatus(message,kind='') {
  const status=$('#form-status');if(!status)return;
  status.textContent=message;
  status.className='form-status '+kind;
}
async function submitBook(event,book) {
  event.preventDefault();if(saving)return;
  const form=event.currentTarget;
  const data=new FormData(form);
  const field=n=>emptyOrNull(String(data.get(n)||''));
  const payload={
    expected_updated_at:book.updated_at,
    book:{
      title:String(data.get('title')||'').trim(),
      status:String(data.get('status')),
      subjects:String(data.get('subjects')||'').split(/\r?\n/).map(s=>s.trim()).filter(Boolean),
      language:field('language'),original_language:field('original_language'),edition_year:field('edition_year'),
      publisher:field('publisher'),source:field('source'),date_added:field('date_added'),
      pages:parseNumber(String(data.get('pages')||'')),cover_url:field('cover_url'),
      cover_page:parseNumber(String(data.get('cover_page')||'')),
      pdf_available:parseBool(String(data.get('pdf_available')||'')),
      searchable_text:parseBool(String(data.get('searchable_text')||'')),ocr:parseBool(String(data.get('ocr')||'')),
      notes:field('notes')
    },
    author_ids:authorSelection.slice(),
    classification_ids:data.getAll('classifications').map(String)
  };
  if(!payload.book.title){setStatus('A title is required.','error');return;}
  saving=true;$('#save-button').disabled=true;setStatus('Saving…');
  try {
    const response=await fetch(`/api/books/${encodeURIComponent(book.id)}`,{
      method:'PATCH',headers:{'Content-Type':'application/json','X-Administratio-Request':'1'},
      credentials:'same-origin',body:JSON.stringify(payload),cache:'no-store'
    });
    const result=await response.json();
    if(!response.ok)throw new Error(result.error||`Save failed (${response.status}).`);
    unsaved=false;
    await refresh();
    setStatus('Saved to Supabase. Librarium may need an index refresh to show changes.','good');
  }catch(error){setStatus(error instanceof Error?error.message:'Could not save.','error');}
  finally{saving=false;const btn=$('#save-button');if(btn)btn.disabled=false;}
}
window.addEventListener('beforeunload',event=>{if(unsaved){event.preventDefault();event.returnValue='';}});
async function init() {
  main.innerHTML='<p class="empty">Loading book index…</p>';
  try {
    catalog=await getCatalog();
    catalog.books.sort((a,b)=>collator.compare(a.title||'',b.title||''));
    const deepLink=location.hash.match(/^#book=([0-9a-f-]{36})$/i);
    if(deepLink && catalog.books.some(b=>b.id===deepLink[1])) {
      selectedId=deepLink[1];const b=catalog.books.find(b=>b.id===selectedId);
      for(const id of classIds(b)) expanded.add(id);
      authorSelection=authorIds(b);
    }
    renderIndex();renderBook();
  }catch(error){
    count.textContent='Catalog unavailable';
    main.innerHTML='<p class="empty" id="load-error"></p>';
    $('#load-error').textContent=error instanceof Error?error.message:'Unable to load the book index.';
  }
}
init();
