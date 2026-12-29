// MapLibre uses 512px tiles. Its zoom is one lower than Leaflet's.
function jinchengStyle(){
  const layers=[{id:'paper',type:'background',paint:{
    'background-color':['interpolate',['linear'],['zoom'],9,'#f3f1ed',10,'#ebe8de']
  }}];
  function add(id,sourceLayer,type,minzoom,paint,filter,layout){
    layers.push({id,source:'osm','source-layer':sourceLayer,type,minzoom,paint,
      ...(filter?{filter}:{}),...(layout?{layout}:{})});
  }
  const kinds=(...values)=>['in',['get','kind'],['literal',values]];
  const scale=(...stops)=>['interpolate',['linear'],['zoom'],...stops];
  const line=(id,source,z,color,width,filter,extra={})=>
    add(id,source,'line',z,{'line-color':color,'line-width':width,...extra},filter,
      {'line-join':'round','line-cap':'round'});
  const water='#aacefd';
  for(const source of ['land','sites']){
    add(source,source,'fill',7,{'fill-color':['match',['get','kind'],
      ['forest','wood','park','nature_reserve'],'#d8e8c8',
      ['grass','meadow','grassland','garden','recreation_ground'],'#d4eabc',
      ['orchard','vineyard','farmland'],'#ecebd5',
      ['commercial','retail'],'#f1e0c8','residential','#e2e2e2',
      ['industrial','quarry'],'#eee6ee',['school','university'],'#f0f0d8',
      ['cemetery','place_of_worship','historic'],'#d3cdbd','hospital','#f9dfe7','transparent']});
  }
  for(const source of ['ocean','water_polygons']) add(source,source,'fill',0,{'fill-color':water});
  line('rivers','water_lines',5,water,scale(7,1,12,2.4,16,6),kinds('river','canal'));
  line('streams','water_lines',11,water,scale(11,.7,16,2),['!',kinds('river','canal')]);
  add('buildings','buildings','fill',13.5,{'fill-color':scale(14,'#eaddd0',16,'#d5c8ad'),
    'fill-outline-color':'#cbbfae','fill-opacity':scale(13.5,0,15,1)});
  const roads=[
    ['paths',13,'#d3c5b6',.4,1,2,['footway','track','path','cycleway','steps']],
    ['lanes',12,'#ffffff',.4,1.8,5,['service','living_street','pedestrian']],
    ['local',10,'#ffffff',.5,2.6,7,['tertiary','residential','unclassified','road']],
    ['secondary',8,'#f7fabf',.7,3.4,9,['secondary']],
    ['arterial',6,'#ffeeaa',1,4,11,['primary','trunk']],
    ['express',5,'#ffcc88',1.4,5,13,['motorway']]
  ];
  for(const edge of [true,false]){
    for(const [id,z,color,a,b,c,types] of roads){
      if(edge&&id==='paths')continue;
      const major=['express','arterial'].includes(id);
      const w=edge?1:0;
      line(id+(edge?'-edge':''),'streets',z,edge?(major?'#e9ac77':'#cfcdca'):color,
        scale(5,.3+.3*w,9,a+.65*w,13,b+w,16,c+1.6*w,19,c*4+2*w),kinds(...types));
    }
  }
  line('rail','streets',8,'#a19e99',scale(8,.65,15,2),kinds('rail','light_rail'),{'line-dasharray':[4,2]});
  line('admin','boundaries',3,'#938c97',scale(5,.7,13,1.6),['<=',['to-number',['get','admin_level'],99],6],
    {'line-dasharray':[5,3],'line-opacity':.72});
  function label(id,source,z,size,color,filter,along=false){
    add(id,source,'symbol',z,{'text-color':color,'text-halo-color':'rgba(255,253,247,.95)','text-halo-width':1.6},
      filter,{'text-field':['coalesce',['get','name:zh'],['get','name'],''],
        'text-font':['Noto Sans Regular'],'text-size':size,'text-padding':4,
        'symbol-placement':along?'line':'point','text-max-width':10});
  }
  label('poi','pois',15,12,'#746550',null);
  label('roads','street_labels',11,scale(11,11,16,14),'#706052',null,true);
  label('rivers-text','water_lines_labels',9,13,'#326cb5',null,true);
  label('lakes','water_polygons_labels',10,13,'#326cb5',null);
  label('hamlets','place_labels',12,12,'#6c6057',kinds('hamlet','neighbourhood','locality'));
  label('villages','place_labels',10,scale(10,12,15,15),'#564f46',kinds('village','suburb','quarter'));
  label('towns','place_labels',8,scale(8,13,13,17),'#49433f',kinds('town','district','county'));
  label('cities','place_labels',4,scale(5,14,10,19),'#393637',kinds('city','municipality'));
  label('regions','place_labels',2,16,'#665f59',kinds('state','country'));
  layers.at(-1).maxzoom=7;
  return {version:8,glyphs:'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
    sources:{osm:{type:'vector',tiles:['https://vector.openstreetmap.org/shortbread_v1/{z}/{x}/{y}.mvt'],maxzoom:14}},layers};
}
