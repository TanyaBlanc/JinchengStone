// Local preview only. The JS API's private security code stays in the Python service.
const localMaps=(()=>{
  let key='', sdkPromise, activeKey;
  const headers={'X-Local-Preview':'1'};
  const enabled=location.origin==='http://127.0.0.1:8876';
  async function load(){
    if(!enabled)return;
    try{
      const res=await fetch('/__amap',{headers,cache:'no-store'});
      if(res.ok)key=(await res.text()).trim();
    }catch{}
  }
  const ready=load();
  function sdk(){
    if(sdkPromise&&key===activeKey)return sdkPromise;
    activeKey=key;
    window._AMapSecurityConfig={serviceHost:location.origin+'/_AMapService'};
    sdkPromise=new Promise((resolve,reject)=>{
      const script=document.createElement('script');
      script.src='https://webapi.amap.com/maps?v=2.0&key='+encodeURIComponent(key);
      script.onload=()=>window.AMap?.Map?resolve(window.AMap):reject(Error());
      script.onerror=()=>reject(Error());
      document.head.appendChild(script);
    }).catch(err=>{sdkPromise=null;throw err});
    return sdkPromise;
  }
  // Shift the viewport centre locally. Leaflet and stored records remain in WGS84.
  function center({lng,lat}){
    if(lng<72||lng>138||lat<0.83||lat>56)return [lng,lat];
    const x=lng-105,y=lat-35,pi=Math.PI,s=t=>Math.sin(t*pi);
    const wave=(20*s(6*x)+20*s(2*x))*2/3;
    const a=-100+2*x+3*y+.2*y*y+.1*x*y+.2*Math.sqrt(Math.abs(x))+wave+
      (20*s(y)+40*s(y/3)+160*s(y/12)+320*s(y/30))*2/3;
    const b=300+x+2*y+.1*x*x+.1*x*y+.1*Math.sqrt(Math.abs(x))+wave+
      (20*s(x)+40*s(x/3)+150*s(x/12)+300*s(x/30))*2/3;
    const rad=lat*pi/180,e=.006693421622965943,m=1-e*Math.sin(rad)**2;
    return [lng+b*180*Math.sqrt(m)/(6378245*Math.cos(rad)*pi),
      lat+a*180*m**1.5/(6378245*(1-e)*pi)];
  }
  function layer(){
    const AmapBase=L.Layer.extend({
      onAdd(owner){
        // Leaflet owns input. Keep the SDK canvas inside its moving pane so
        // dragging never depends on the SDK's asynchronous tile refresh.
        const frame=this.frame=L.DomUtil.create('div','amap-frame leaflet-zoom-animated',owner.getPane('tilePane'));
        const host=L.DomUtil.create('div','amap-underlay',frame);
        const position=()=>{
          const size=owner.getSize();
          frame.style.width=size.x+'px';
          frame.style.height=size.y+'px';
          L.DomUtil.setPosition(frame,owner.containerPointToLayerPoint([0,0]));
          this.anchor=owner.getCenter();
          this.level=owner.getZoom();
        };
        position();
        const commit=()=>{
          cancelAnimationFrame(this.pending);
          position();
          if(this.view)this.view.setZoomAndCenter(this.level,center(this.anchor),true);
        };
        const transform=(target,zoom)=>{
          const scale=owner.getZoomScale(zoom,this.level);
          const offset=owner.project(this.anchor,zoom).subtract(owner.project(target,zoom))
            .add(owner.getSize().multiplyBy((1-scale)/2));
          L.DomUtil.setTransform(frame,owner.containerPointToLayerPoint([0,0]).add(offset),scale);
        };
        this.events={
          zoomanim:e=>transform(e.center,e.zoom),
          zoom:()=>transform(owner.getCenter(),owner.getZoom()),
          move:()=>{
            if(owner.getZoom()!==this.level)return;
            // Refill exposed edges during long drags without queuing SDK animations.
            if(owner.latLngToContainerPoint(this.anchor).distanceTo(owner.getSize().divideBy(2))>96){
              cancelAnimationFrame(this.pending);
              this.pending=requestAnimationFrame(commit);
            }
          },
          moveend:commit,
          resize:()=>{commit();this.view?.resize?.()}
        };
        this.oldInertia=owner.options.inertia;
        owner.options.inertia=false;
        owner.on(this.events);
        const failure=()=>{if(host.isConnected)baseNotice('高德未能加载，请核对 Web 端 Key、安全密钥、域名白名单和网络。')};
        baseNotice('正在载入高德地图…');
        this.timer=setTimeout(failure,18000);
        sdk().then(A=>{
          if(!host.isConnected)return;
          const view=this.view=new A.Map(host,{viewMode:'2D',center:center(owner.getCenter()),zoom:owner.getZoom(),
            zooms:[2,19],features:['bg','road','building','point'],animateEnable:false,
            dragEnable:true,zoomEnable:true,keyboardEnable:false,showLabel:true,resizeEnable:true});
          view.on('complete',()=>{if(host.isConnected){clearTimeout(this.timer);baseNotice('')}});
          view.on('error',failure);
          commit();
        }).catch(failure);
      },
      onRemove(owner){
        clearTimeout(this.timer);
        owner.off(this.events);
        owner.options.inertia=this.oldInertia;
        cancelAnimationFrame(this.pending);
        this.view?.destroy();
        this.frame.remove();
      }
    });
    return new AmapBase();
  }
  function panel(){
    return `<form class="map-key-panel" id="amap-settings" hidden autocomplete="off">
      <label for="amap-web-key">高德地图 · Web 端（JS API）</label>
      <p>两项均取自同一个应用。保存到本机后，各浏览器可直接使用。</p>
      <input id="amap-web-key" name="key" type="password" required pattern="[A-Za-z0-9_\\-]{16,128}" placeholder="Web 端 Key" autocomplete="off">
      <label for="amap-security">安全密钥（securityJsCode）</label>
      <input id="amap-security" name="security" type="password" required placeholder="配套安全密钥" autocomplete="new-password">
      <p role="alert"></p>
      <div class="map-key-actions"><a href="https://console.amap.com/dev/key/app" target="_blank" rel="noopener noreferrer">高德控制台</a>
      <button type="button" id="amap-cancel">取消</button><button class="red-button">保存并使用</button></div>
    </form>`;
  }
  function bind(select){
    const form=document.getElementById('amap-settings');
    const close=()=>{form.hidden=true;form.reset();form.querySelector('[role=alert]').textContent=''};
    const open=()=>{
      document.getElementById('tianditu-key-panel').hidden=true;
      form.hidden=false;
      form.elements.key.focus();
    };
    document.getElementById('amap-edit').onclick=open;
    document.getElementById('amap-cancel').onclick=close;
    form.onsubmit=async e=>{
      e.preventDefault();
      const data=Object.fromEntries(new FormData(form));
      try{
        const res=await fetch('/__amap',{headers,method:'POST',body:JSON.stringify({key:data.key.trim(),security:data.security.trim()})});
        if(!res.ok)throw Error();
        key=data.key.trim();
        close();
        if(activeKey){location.replace('#/map?base=amap');location.reload();return}
        if(form.isConnected)select('amap');
      }catch{form.querySelector('[role=alert]').textContent='未能保存，请核对两项输入与本地预览服务。'}
    };
    return open;
  }
  return {enabled,ready,layer,panel,bind,configured:()=>Boolean(key)};
})();
