const Corrections = (() => {
  const labels = {
    title:'题名', dating:'年代', place:'现存地', originalPlace:'原址', county:'县区', town:'乡镇', village:'村落',
    temple:'寺院／庙宇', site:'遗址／建筑', specificSpot:'具体安置点', lon:'现存地经度', lat:'现存地纬度',
    origLon:'原址经度', origLat:'原址纬度', face:'刻面', objectType:'形制类别', inscriptionType:'题材类别',
    material:'材质', size:'尺寸', status:'存佚状态', condition:'保存状况', intro:'简介', bibliography:'著录出处'
  };
  const label = key => key==='photo'?'补充照片':key==='collation'?'会校版本':labels[key] || '碑文录文 · 版本' + (Number(key.slice(11))+1);
  async function request(path, data, token='') {
    const response = await fetch(path, {method:'POST',headers:{
      'Content-Type':'application/json','X-Local-Preview':'1','X-Review-Key':token
    }, body:JSON.stringify(data)});
    const result = await response.json().catch(()=>({error:'本地服务暂不可用，请稍后重试。'}));
    if(!response.ok || result.error) throw Error(result.error || '请求失败');
    return result;
  }
  function bind(x) {
    if(location.host!=='127.0.0.1:8876') return;
    photoEntry(x);
    const versions = x.transcripts || [];
    const button=document.createElement('button');
    button.className='fix-link';
    button.type='button';
    button.textContent='信息纠错';
    document.querySelector('.reader-heading').append(button);
    button.onclick=()=>{
      openForm(x, '');
    };
  }
  function openForm(x, initial) {
    const dialog=document.createElement('dialog');
    dialog.className='fix-dialog';
    dialog.setAttribute('aria-labelledby','fix-title');
    dialog.innerHTML=`
      <header><button type="button" aria-label="关闭">×</button><h2 id="fix-title">信息纠错</h2><p></p></header>
      <form>
        <label>纠错字段<select name="field" required></select></label>
        <div class="fix-caption">当前记录</div><div class="fix-old" tabindex="0"></div>
        <div class="fix-edit">
          <label>建议改为<textarea name="suggestion" required maxlength="4000" rows="3"></textarea></label>
          <label>修改依据<textarea name="evidence" required maxlength="2000" rows="2" placeholder="如原书页码、图版位置或实地调查记录"></textarea></label>
          <label>贡献者署名<input name="author" maxlength="60" placeholder="选填，留空为匿名"></label>
          <label>回执邮箱（选填）<input type="email" name="email" maxlength="254" autocomplete="email" placeholder="填写后接收投稿和审核回执"></label><small>仅用于回执，不公开。留空也可提交。</small>
        </div>
        <div class="fix-check" hidden></div>
        <p class="fix-note">每次提交一处建议，仅存入本机审核库。原始记录将保留。</p>
        <div role="alert"></div>
        <footer><button type="button">取消</button><button type="submit">核对投稿 →</button></footer>
      </form>`;
    document.body.append(dialog);
    const get=s=>dialog.querySelector(s);
    const form=get('form'), {field,suggestion,evidence,author}=form.elements;
    const close=get('header button'), back=get('footer button'), next=get('[type=submit]');
    const original=get('.fix-old'), preview=get('.fix-check'), error=get('[role=alert]');
    get('header p').textContent=[x.id,x.title,x.face].filter(Boolean).join(' · ');
    const values=new Map();
    const colText=(x.collationText ?? x.collation?.text ?? '');
    if(typeof colText==='string' && colText.trim()) values.set('collation',colText);
    for(const [i,t] of (x.transcripts||[]).entries()) values.set('transcript-'+i,t.body||'');
    for(const key in labels) values.set(key,key==='bibliography'?(x.bibliography||[]).map(b=>b.text).join('\n'):String(x[key]??''));
    field.add(new Option('请选择纠错字段',''));
    for(const key of values.keys()) field.add(new Option(label(key),key));
    field.value=(initial && values.has(initial))?initial:'';
    function change() {
      if(!field.value){
        original.textContent='请先选择要纠错的字段';
        suggestion.placeholder='请先选择纠错字段，再填写建议内容';
        error.textContent='';
        return;
      }
      original.textContent=values.get(field.value)||'未著录';
      original.scrollTop=0;
      suggestion.placeholder=(field.value==='collation'||field.value.startsWith('transcript-'))?'请注明原句和拟改文字，如「某字」应作「某字」':'填写建议内容';
      error.textContent='';
    }
    field.onchange=change;
    change();
    function stage(check) {
      field.disabled=check;
      get('.fix-edit').hidden=check;
      preview.hidden=!check;
      back.textContent=check?'返回修改':'取消';
      next.textContent=check?'提交审核':'核对投稿 →';
      get('h2').textContent=check?'核对投稿':'信息纠错';
      dialog.scrollTop=0;
    }
    close.onclick=()=>dialog.close();
    back.onclick=()=>preview.hidden?dialog.close():stage(false);
    dialog.oncancel=e=>{if(next.disabled)e.preventDefault()};
    dialog.onclose=()=>{dialog.remove(); window.removeEventListener('hashchange',leave)};
    function leave(){dialog.close()}
    window.addEventListener('hashchange',leave);
    form.onsubmit=async e=>{
      e.preventDefault();
      if(next.disabled)return;
      if(!field.value){
        error.textContent='请先选择纠错字段。';field.focus();return;
      }
      const data={entry:x.id,field:field.value,original:values.get(field.value),
        suggestion:suggestion.value.trim(),evidence:evidence.value.trim(),author:author.value.trim(),email:form.elements.email.value.trim()};
      if(!data.suggestion||!data.evidence||data.suggestion===data.original.trim()){
        error.textContent='请填写与原值不同的建议，并说明依据。';return;
      }
      error.textContent='';
      if(preview.hidden){
        preview.textContent=['建议改为　'+data.suggestion,'修改依据　'+data.evidence,'贡献者　'+(data.author||'匿名'),'回执邮箱　'+(data.email||'不接收')].join('\n\n');
        return stage(true);
      }
      next.disabled=back.disabled=close.disabled=true;
      try {
        const result=await request('/__corrections',data);
        get('h2').textContent='已提交 · 待审核';
        form.replaceChildren();
        const receipt=document.createElement('p');
        receipt.textContent='投稿编号 '+result.receipt+'。建议已保存至本机，原条目未改动。'+(result.mail||'');
        const done=document.createElement('button');
        done.type='button';done.textContent='返回条目';done.onclick=close.onclick;
        form.append(receipt,done);done.focus();
      } catch(err){error.textContent=err.message}
      finally{next.disabled=back.disabled=close.disabled=false}
    };
    dialog.showModal();
  }
  function photoEntry(x) {
    const gallery=document.querySelector('.reader-gallery');
    const button=document.createElement('button');
    button.type='button';
    button.className='photo-entry';
    button.innerHTML='<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M2 7h5l2-3h6l2 3h5v13H2z"/><circle cx="12" cy="13" r="4"/></svg>补充照片';
    button.onclick=()=>openPhoto(x);
    const well=gallery.querySelector('.image-well');
    if(well) well.append(button);
    else gallery.querySelector('h2').append(button);
  }
  function openPhoto(x) {
    const dialog=document.createElement('dialog');
    dialog.className='fix-dialog photo-dialog';
    dialog.setAttribute('aria-labelledby','photo-title');
    dialog.innerHTML=`
      <header><button type="button" aria-label="关闭">×</button><h2 id="photo-title">补充现场照片</h2><p></p></header>
      <form>
        <div class="photo-select">
          <img hidden alt="待提交照片预览">
          <label class="photo-picker"><span>＋ 选择照片</span>
            <input type="file" accept="image/jpeg,image/png,image/webp" required aria-label="选择照片">
          </label>
          <small>每次一张 · JPG、PNG 或 WebP · 最大 15 MB</small>
        </div>
        <div class="photo-fields">
          <div class="photo-pair">
            <label>拍摄部位<select name="view" required><option value="">请选择</option>
            <option>碑阳全景</option><option>碑阴</option><option>碑侧</option><option>文字局部</option><option>周边环境</option><option>其他</option></select></label>
            <label>拍摄日期（选填）<input type="date" name="taken"></label>
          </div>
          <label>摄影者署名<input name="author" maxlength="60" placeholder="选填，留空为匿名"></label>
          <label>回执邮箱（选填）<input type="email" name="email" maxlength="254" autocomplete="email" placeholder="填写后接收投稿和审核回执"></label><small>仅用于回执，不公开。留空也可提交。</small>
          <label>照片说明<textarea name="note" rows="2" maxlength="1000" placeholder="选填，如拍摄位置、对应行次或保存状况"></textarea></label>
          <label class="photo-rights"><input type="checkbox" required>我有权提供此照片，并同意审核后在本数据库公开展示。</label>
        </div>
        <div class="fix-check" hidden></div>
        <p class="fix-note">仅提交至本机审核库。系统将移除照片元数据并保存高清 JPEG 副本，请自行保留原片。</p>
        <div role="alert"></div>
        <footer><button type="button">取消</button><button type="submit">核对投稿 →</button></footer>
      </form>`;
    document.body.append(dialog);
    const get=s=>dialog.querySelector(s), form=get('form'), file=get('input[type=file]');
    const image=get('img'), error=get('[role=alert]'), summary=get('.fix-check');
    const close=get('header button'), back=get('footer button'), next=get('[type=submit]');
    const today=new Date();
    form.elements.taken.max=new Date(today.getTime()-today.getTimezoneOffset()*60000).toISOString().slice(0,10);
    get('header p').textContent=[x.id,x.title,x.face].filter(Boolean).join(' · ');
    let url='', data, ready=false;
    function resetImage(){
      URL.revokeObjectURL(url);
      image.hidden=true;
      image.removeAttribute('src');
      ready=false;
      get('.photo-picker span').textContent='＋ 选择照片';
    }
    file.onchange=async()=>{
      resetImage();
      error.textContent='';
      const f=file.files[0];
      if(!f)return;
      if(!['image/jpeg','image/png','image/webp'].includes(f.type)||!f.size||f.size>15*1024*1024){
        file.value='';error.textContent='请选择 15 MB 以内的 JPG、PNG 或 WebP 照片。';return;
      }
      url=URL.createObjectURL(f);
      image.src=url;
      try{
        await image.decode();
        if(f!==file.files[0])return;
        if(image.naturalWidth*image.naturalHeight>50000000||Math.max(image.naturalWidth,image.naturalHeight)>16000)
          throw Error();
        image.hidden=false;
        get('.photo-picker span').textContent='更换照片';
        ready=true;
      }catch{
        if(f!==file.files[0])return;
        resetImage();file.value='';error.textContent='照片无法读取或尺寸过大，请检查后重新选择。';
      }
    };
    function check(on){
      get('.photo-fields').hidden=get('.photo-picker').hidden=get('small').hidden=on;
      summary.hidden=!on;
      get('h2').textContent=on?'核对照片投稿':'补充现场照片';
      back.textContent=on?'返回修改':'取消';
      next.textContent=on?'提交审核':'核对投稿 →';
      dialog.scrollTop=0;
    }
    function leave(){dialog.close()}
    close.onclick=leave;
    back.onclick=()=>summary.hidden?leave():check(false);
    dialog.oncancel=e=>{if(next.disabled)e.preventDefault()};
    dialog.onclose=()=>{URL.revokeObjectURL(url);dialog.remove();window.removeEventListener('hashchange',leave)};
    window.addEventListener('hashchange',leave);
    form.onsubmit=async e=>{
      e.preventDefault();
      if(!ready||next.disabled)return;
      error.textContent='';
      if(summary.hidden){
        data={entry:x.id,...Object.fromEntries(new FormData(form)),consent:true};
        summary.textContent=[data.view,data.taken||'日期不详',data.author.trim()||'匿名'].join(' · ')+
          '\n'+data.note.trim()+'\n回执邮箱　'+(data.email||'不接收')+'\n已确认授权在本数据库公开展示。';
        return check(true);
      }
      close.disabled=back.disabled=next.disabled=true;
      next.textContent='提交中…';
      try{
        const response=await fetch('/__photos',{method:'POST',body:file.files[0],headers:{
          'X-Local-Preview':'1','X-Photo-Info':encodeURIComponent(JSON.stringify(data))
        }});
        const result=await response.json();
        if(!response.ok)throw Error(result.error);
        get('h2').textContent='照片已提交 · 待审核';
        form.innerHTML='<p></p><footer><button type="button">返回条目</button><button type="button">继续补图</button></footer>';
        form.querySelector('p').textContent='投稿编号 '+result.receipt+'。原有图版保持不变。'+(result.mail||'');
        get('footer button').onclick=leave;
        get('footer button:last-child').onclick=()=>{leave();openPhoto(x)};
      }catch(err){
        error.textContent=err.name==='Error'?err.message:'提交失败，请检查本地服务后重试。';
        next.textContent='提交审核';
      }finally{close.disabled=back.disabled=next.disabled=false}
    };
    dialog.showModal();
  }
  return {bind,label,request};
})();
