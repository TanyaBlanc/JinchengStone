const NewEntry = (() => {
  const fields={county:'县区',place:'现存地',dating:'年代',face:'刻面',lon:'经度',lat:'纬度',material:'材质',size:'尺寸',source:'发现经过或文献出处',transcript:'录文',difference:'区别说明',author:'贡献者署名'};
  function element(parent,tag,text){
    const node=document.createElement(tag);
    node.textContent=text;
    parent.append(node);
    return node;
  }
  function candidates(box,result){
    box.replaceChildren();
    element(box,'h3','已核对 '+result.checked+' 条公开记录');
    element(box,'p',result.total?'找到 '+result.total+' 条线索，按相关性列出前 '+result.matches.length+' 条。':'暂未发现相似记录。仍请留意异名和移藏情况。');
    for(const r of result.matches){
      const card=element(box,'div','');
      card.className='entry-candidate';
      const link=element(card,'a',r.title+' ↗');
      link.target='_blank';link.rel='noopener';link.href='/#/entry/'+encodeURIComponent(r.id);
      element(card,'small',[r.id,r.face,'载体 '+(r.monumentId||r.id)].filter(Boolean).join(' · '));
      element(card,'div',[r.dating,r.county,r.place,r.originalPlace?'原址 '+r.originalPlace:''].filter(Boolean).join(' · '));
      element(card,'small',(r.strong?'高度相似　':'')+r.reasons.join('、'));
    }
  }
  function mount(main,keyword){
    main.innerHTML=`
      <h1>新增石刻</h1>
      <p>先核对库中已有记录。若已收录，请打开原条目纠错或补充照片。</p>
      <form>
        <section>
          <h2>一　查找相似条目</h2>
          <label>题名或暂拟名<input name="title" required maxlength="160" placeholder="无题名时，可用村名、年代和碑种组合"></label>
          <div class="entry-pair">
            <label>县区<select name="county" required><option value="">请选择</option>
            <option>城区</option><option>泽州县</option><option>高平市</option><option>阳城县</option><option>陵川县</option><option>沁水县</option></select></label>
            <label>年代（选填）<input name="dating" maxlength="80" placeholder="年号或公元年"></label>
          </div>
          <label>现存地<input name="place" required maxlength="250" placeholder="乡镇、村、寺庙或具体安置点"></label>
          <label>刻面（选填）<input name="face" maxlength="50" placeholder="如碑阳、碑阴或碑侧"></label>
          <details><summary>补充 WGS84 坐标（选填）</summary>
          <div class="entry-pair"><label>经度<input name="lon" type="number" min="0" max="180" step="any"></label>
          <label>纬度<input name="lat" type="number" min="0" max="90" step="any"></label></div></details>
          <button type="button" id="match-entry">查重并继续 →</button>
          <p id="match-error" role="alert"></p>
        </section>
        <aside><h2>查重结果</h2>
          <div id="entry-hits" aria-live="polite"><p>填写题名、县区和地点后，系统会比较简繁题名、别名、现存地、原址和年代。提供坐标可同时查找附近 300 米内的参考点。</p>
          <p>同一方石刻可能分面著录。请对照载体编号、刻面和图版判断。</p></div>
        </aside>
        <section id="entry-extra" hidden>
          <h2>二　补充资料</h2>
          <label><span id="difference-label">区别说明（选填）</span><textarea name="difference" maxlength="1500" placeholder="如同名异碑、同石另面，请说明差异及关联条目编号"></textarea></label>
          <label>发现经过或文献出处<textarea required name="source" maxlength="2000" placeholder="如调查时间、现场情况，或书名、卷次和页码"></textarea></label>
          <div class="entry-pair"><label>材质（选填）<input name="material" maxlength="80"></label><label>尺寸（选填）<input name="size" maxlength="100" placeholder="请注明单位"></label></div>
          <label>录文（选填）<textarea name="transcript" maxlength="12000"></textarea></label>
          <label>参考照片（选填，限一张，15 MB 以内）<input type="file" accept="image/jpeg,image/png,image/webp"></label>
          <img alt="参考照片预览" hidden>
          <label class="entry-check" hidden><input type="checkbox" id="permission">我有权提供此照片，并同意审核后在本数据库公开展示。</label>
          <label>贡献者署名<input name="author" maxlength="60" placeholder="选填，留空为匿名"></label>
          <label>回执邮箱（选填）<input type="email" name="email" maxlength="254" autocomplete="email" placeholder="填写后接收投稿和审核回执"></label><small>仅用于回执，不公开。留空也可提交。</small>
          <label class="entry-check"><input type="checkbox" required id="confirmed">已核对查重结果，确认仍需新增条目。</label>
          <button type="submit">核对投稿 →</button>
          <p role="alert"></p>
        </section>
      </form>`;
    const get=s=>main.querySelector(s),form=get('form'),extra=get('#entry-extra'),hits=get('#entry-hits');
    const file=get('[type=file]'),image=get('img'),rights=get('#permission'),check=get('#match-entry');
    form.elements.title.value=keyword.slice(0,160);
    let revision='',photoURL='';
    const read=()=>Object.fromEntries(new FormData(form));
    function reset(){
      revision='';extra.hidden=true;get('#confirmed').checked=false;
      hits.textContent='请点击「查重并继续」核对当前信息。';
      get('#match-error').textContent='';
    }
    get('section').oninput=reset;
    check.onclick=async()=>{
      reset();check.disabled=true;
      try{
        for(const input of get('section').querySelectorAll('input,select')){
          if(!input.reportValidity())return;
        }
        const values=read();
        hits.textContent='正在查重…';
        const info=await Corrections.request('/__match',Object.fromEntries(['title','county','place','face','dating','lon','lat'].map(k=>[k,values[k]])));
        if(Object.keys(values).some(k=>read()[k]!==values[k]))return;
        candidates(hits,info);
        revision=info.revision;
        const strong=info.matches.some(r=>r.strong);
        form.elements.difference.required=strong;
        get('#difference-label').textContent=strong?'存在高度相似条目，请说明区别':'区别说明（选填）';
        extra.hidden=false;
        if(matchMedia('(max-width:800px)').matches)get('aside').scrollIntoView();
        else extra.scrollIntoView({block:'nearest'});
      }catch(e){hits.textContent='查重未完成';get('#match-error').textContent=e.message}
      finally{check.disabled=false}
    };
    file.onchange=()=>{
      URL.revokeObjectURL(photoURL);
      const f=file.files[0];
      file.setCustomValidity('');image.hidden=true;
      rights.checked=false;rights.required=!!f;rights.parentElement.hidden=!f;
      if(!f)return;
      if(!f.size||f.size>15*1024*1024||!['image/jpeg','image/png','image/webp'].includes(f.type)){
        file.setCustomValidity('请选择 15 MB 以内的 JPG、PNG 或 WebP 照片。');file.reportValidity();return;
      }
      photoURL=URL.createObjectURL(f);image.src=photoURL;image.hidden=false;
    };
    function cleanup(){URL.revokeObjectURL(photoURL);document.querySelector('.new-preview')?.remove()}
    window.addEventListener('hashchange',cleanup,{once:true});
    form.onsubmit=e=>{
      e.preventDefault();
      if(!revision)return check.click();
      const values=read(),photo=file.files[0];
      const dialog=document.createElement('dialog');
      dialog.className='fix-dialog new-preview';
      element(dialog,'h2','核对新增石刻');
      element(dialog,'h3',values.title);
      for(const [k,label] of Object.entries(fields))if(values[k])element(dialog,'p',label+'　'+values[k]);
      element(dialog,'p','回执邮箱　'+(values.email||'不接收'));
      if(photo)dialog.append(image.cloneNode());
      element(dialog,'small','仅提交至本机审核库。审核采纳后由编辑另行编目。');
      const error=element(dialog,'div','');error.setAttribute('role','alert');
      const footer=element(dialog,'footer','');
      const back=element(footer,'button','返回修改'),send=element(footer,'button','提交审核');
      send.type='submit';
      back.onclick=()=>dialog.close();
      dialog.oncancel=e=>{if(send.disabled)e.preventDefault()};
      dialog.onclose=()=>dialog.remove();
      document.body.append(dialog);dialog.showModal();
      send.onclick=async()=>{
        send.disabled=back.disabled=true;
        try{
          const header=JSON.stringify({...values,revision,confirmed:get('#confirmed').checked,consent:rights.checked});
          const response=await fetch('/__new',{method:'POST',headers:{'X-Local-Preview':'1'},body:new Blob([header,'\n',photo||''])});
          const result=await response.json();
          if(!response.ok)throw Error(result.error);
          dialog.close();main.replaceChildren();
          element(main,'h1','已提交 · 待审核');
          element(main,'p',values.title+'　临时编号 '+result.entry);
          if(result.mail)element(main,'p',result.mail);
          element(main,'a','返回检索').href='#/search';
          window.scrollTo(0,0);
        }catch(err){error.textContent=err.message;send.disabled=back.disabled=false}
      };
    };
  }
  return {mount,candidates,fields};
})();
