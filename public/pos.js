/* Shop owner tools: till (POS), stock and reports. Loaded after app.js; uses its helpers (api, el, $, fmt, toast). */
(function(){
var S=window.SMD,api=S.api,el=S.el,$=S.$,fmt=S.fmt,toast=S.toast;
var TAB="shop",items=[],custs=[],cart={},method="cash",R=null;
function today(){return new Date(Date.now()+3*3600e3).toISOString().slice(0,10)}
function clear(n){while(n.firstChild)n.removeChild(n.firstChild);return n}
function btn(t,c,f){var b=el("button","btn "+(c||""),t);b.type="button";if(f)b.onclick=f;return b}
function inp(type,ph,val,label){var i=document.createElement("input");i.type=type;if(ph)i.placeholder=ph;if(val!=null)i.value=val;if(type==="number"){i.inputMode="numeric";i.min="0"}if(label)i.setAttribute("aria-label",label);return i}
function err(e){toast(e&&e.message?e.message:"Something went wrong")}
function when(t){return new Date(t).toLocaleTimeString("en-KE",{hour:"2-digit",minute:"2-digit",timeZone:"Africa/Nairobi"})}

/* ---- tabs ---- */
window.ownerTabs=function(){
  var bar=$("oTabs");if(!bar||bar.dataset.on)return;bar.dataset.on="1";
  [["shop","My shop"],["till","Sell"],["stock","Stock"],["rep","Reports"]].forEach(function(t){var b=el("button","ot"+(t[0]==="shop"?" on":""),t[1]);b.type="button";b.dataset.t=t[0];b.onclick=function(){show(t[0])};bar.appendChild(b)})};
function show(t){TAB=t;Array.prototype.forEach.call(document.querySelectorAll("#oTabs .ot"),function(b){b.classList.toggle("on",b.dataset.t===t)});
  Array.prototype.forEach.call(document.querySelectorAll("#v-owner .opane"),function(p){p.style.display=p.dataset.p===t?"block":"none"});
  if(t==="till")loadTill();if(t==="stock")loadStock();if(t==="rep")loadRep(R&&R.from||today())}

/* ---- till ---- */
function loadTill(){api("GET","/owner/stock").then(function(s){items=s.items.filter(function(i){return i.active});return api("GET","/owner/customers")}).then(function(c){custs=c;drawTill()}).catch(err)}
function cartTotal(){var t=0;Object.keys(cart).forEach(function(id){t+=cart[id].q*cart[id].price});return t}
function drawTill(){var p=clear($("pTill"));
  var c=el("div","card");c.appendChild(el("b",null,"New sale"));
  var q=inp("search","Search goods","","Search goods");q.id="tSearch";c.appendChild(q);
  var grid=el("div","pgrid");c.appendChild(grid);
  function paint(){clear(grid);var f=q.value.trim().toLowerCase(),n=0;items.forEach(function(i){if(f&&(i.name+" "+i.unit).toLowerCase().indexOf(f)<0)return;n++;
      var out=i.stock!==null&&i.stock<=0,b=el("button","pit"+(out?" out":""));b.type="button";b.disabled=out&&false;
      b.appendChild(el("b",null,i.name));b.appendChild(el("small",null,i.unit+" · "+fmt(i.price)));
      if(i.stock!==null)b.appendChild(el("span","pst"+(i.isLow?" low":""),out?"Sold out":i.stock+" left"));
      b.onclick=function(){if(out)return toast(i.name+" is sold out");var cur=cart[i.id]||{q:0,price:i.price,name:i.name,unit:i.unit,stock:i.stock};if(i.stock!==null&&cur.q+1>i.stock)return toast("Only "+i.stock+" "+i.name+" in stock");cur.q++;cart[i.id]=cur;drawCart()};grid.appendChild(b)});
    if(!n)grid.appendChild(el("p","note","No goods match. Add goods under My shop."))}
  q.oninput=paint;paint();p.appendChild(c);
  var cc=el("div","card");cc.id="tCart";p.appendChild(cc);var hist=el("div","card");hist.id="tHist";p.appendChild(hist);drawCart();loadSales()}
function drawCart(){var c=clear($("tCart")),ids=Object.keys(cart);c.appendChild(el("b",null,"Cart"));
  if(!ids.length){c.appendChild(el("p","note","Tap goods above to add them."));return}
  ids.forEach(function(id){var l=cart[id],r=el("div","cl");r.appendChild(el("span","cn",l.name+(l.unit?" ("+l.unit+")":"")));
    var m=btn("−","sec sm",function(){l.q--;if(l.q<1)delete cart[id];drawCart()}),pl=btn("+","sec sm",function(){if(l.stock!==null&&l.q+1>l.stock)return toast("Only "+l.stock+" in stock");l.q++;drawCart()});
    var pr=inp("number","",l.price,"Price");pr.className="pr";pr.onchange=function(){var v=parseInt(pr.value,10);l.price=v>=0?v:l.price;drawCart()};
    r.appendChild(m);r.appendChild(el("b","qn",String(l.q)));r.appendChild(pl);r.appendChild(pr);c.appendChild(r)});
  var d=inp("number","0","","Discount KES");d.id="tDisc";var dl=el("label",null,"Discount (KES)");dl.htmlFor="tDisc";c.appendChild(dl);c.appendChild(d);
  var tot=el("div","big","");function upd(){var dv=Math.max(0,Math.min(cartTotal(),parseInt(d.value,10)||0));tot.textContent="Total "+fmt(cartTotal()-dv)}d.oninput=upd;upd();c.appendChild(tot);
  var seg=el("div","seg");["cash","mpesa","credit"].forEach(function(m){var b=el("button","sg"+(method===m?" on":""),{cash:"Cash",mpesa:"M-Pesa",credit:"Credit"}[m]);b.type="button";b.onclick=function(){method=m;drawCart()};seg.appendChild(b)});c.appendChild(seg);
  if(method==="mpesa")c.appendChild(el("p","note","Customer pays to your own M-Pesa till or number. Record it here once you see the payment."));
  var cs=document.createElement("select");cs.id="tCust";cs.setAttribute("aria-label","Customer");cs.add(new Option(method==="credit"?"Choose customer":"Walk-in customer (optional)",""));custs.forEach(function(x){cs.add(new Option(x.name+(x.owes?" · owes "+fmt(x.owes):""),String(x.id)))});cs.add(new Option("+ New customer","new"));c.appendChild(cs);
  var nb=el("div","row");nb.style.display="none";var nn=inp("text","Customer name","","Customer name"),np=inp("tel","Phone (optional)","","Customer phone");nb.appendChild(nn);nb.appendChild(np);c.appendChild(nb);cs.onchange=function(){nb.style.display=cs.value==="new"?"grid":"none"};
  var pn=null;if(method==="credit"){pn=inp("number","Paid now (optional)","","Paid now");c.appendChild(pn)}
  var go=btn("Complete sale","",function(){var body={lines:ids.map(function(id){return{id:+id,q:cart[id].q,price:cart[id].price}}),method:method,discount:parseInt(d.value,10)||0};
    if(cs.value==="new")body.customer={name:nn.value,phone:np.value};else if(cs.value)body.customerId=+cs.value;
    if(pn&&pn.value)body.paid=parseInt(pn.value,10)||0;go.disabled=true;
    api("POST","/owner/sales",body).then(function(s){cart={};go.disabled=false;toast("Sale saved");receipt(s);loadTill()},function(e){go.disabled=false;err(e)})});go.style.marginTop="12px";c.appendChild(go)}
function loadSales(){api("GET","/owner/sales").then(function(j){var h=clear($("tHist"));h.appendChild(el("b",null,"Today's sales"));if(!j.sales.length)h.appendChild(el("p","note","No sales yet today."));
  j.sales.forEach(function(s){var r=el("div","sr"+(s.status==="void"?" void":""));r.appendChild(el("span",null,"#"+s.no+" · "+when(s.created)+(s.customer?" · "+s.customer:"")));r.appendChild(el("b",null,fmt(s.total)));
    var sub=el("small",null,s.status==="void"?"Cancelled":({cash:"Cash",mpesa:"M-Pesa",credit:"Credit"}[s.method])+(s.owing?" · owing "+fmt(s.owing):""));r.appendChild(sub);
    var a=el("div","sa");a.appendChild(btn("Receipt","sec sm",function(){receipt(s)}));
    if(s.status==="done"&&s.owing>0)a.appendChild(btn("Take payment","sec sm",function(){var v=prompt("Amount received (KES), up to "+s.owing,String(s.owing));if(v===null)return;api("POST","/owner/sales/"+s.id+"/pay",{amount:parseInt(v,10)}).then(function(){toast("Payment recorded");loadTill()},err)}));
    if(s.status==="done")a.appendChild(btn("Cancel","sec sm dng",function(){if(confirm("Cancel sale #"+s.no+"? Stock will be put back."))api("POST","/owner/sales/"+s.id+"/void",{}).then(function(){toast("Sale cancelled");loadTill()},err)}));
    r.appendChild(a);h.appendChild(r)})},err)}
function receipt(s){var o=$("rcpt");o.textContent="";o.style.display="flex";var b=el("div","rbox");
  var shop=(S.shop()&&S.shop().name)||"Receipt";b.appendChild(el("h3",null,shop));b.appendChild(el("small",null,"Receipt #"+s.no+" · "+new Date(s.created).toLocaleString("en-KE",{timeZone:"Africa/Nairobi"})+(s.customer?" · "+s.customer:"")));
  var txt=shop+"\nReceipt #"+s.no+"\n";
  s.lines.forEach(function(l){var t=l.qty+" × "+l.name+(l.unit?" ("+l.unit+")":"");var r=el("div","rl");r.appendChild(el("span",null,t));r.appendChild(el("span",null,fmt(l.qty*l.price)));b.appendChild(r);txt+=t+"  "+fmt(l.qty*l.price)+"\n"});
  if(s.discount){var d=el("div","rl");d.appendChild(el("span",null,"Discount"));d.appendChild(el("span",null,"− "+fmt(s.discount)));b.appendChild(d);txt+="Discount -"+fmt(s.discount)+"\n"}
  var t=el("div","rl tot");t.appendChild(el("span",null,"Total"));t.appendChild(el("span",null,fmt(s.total)));b.appendChild(t);txt+="Total "+fmt(s.total)+"\n";
  var pm=({cash:"Paid in cash",mpesa:"Paid by M-Pesa",credit:"Credit: paid "+fmt(s.paid)+", owing "+fmt(s.total-s.paid)})[s.method];if(s.status==="void")pm="CANCELLED";b.appendChild(el("p","note",pm));txt+=pm+"\nThank you!";b.appendChild(el("p","note","Thank you! · Powered by Kayafrica"));
  var a=el("div","ra");a.appendChild(btn("Share","",function(){if(navigator.share)navigator.share({text:txt}).catch(function(){});else window.open("https://wa.me/?text="+encodeURIComponent(txt),"_blank","noopener")}));
  a.appendChild(btn("Print","sec",function(){document.body.classList.add("printing");window.print();setTimeout(function(){document.body.classList.remove("printing")},500)}));
  a.appendChild(btn("Close","sec",function(){o.style.display="none"}));b.appendChild(a);o.appendChild(b)}

/* ---- stock ---- */
function loadStock(){api("GET","/owner/stock").then(function(s){var p=clear($("pStock"));
  var low=s.items.filter(function(i){return i.isLow});
  if(low.length){var w=el("div","card warnc");w.appendChild(el("b",null,"Running low"));low.forEach(function(i){w.appendChild(el("p","note",i.name+" ("+i.unit+"): "+i.stock+" left"))});p.appendChild(w)}
  var c=el("div","card");c.appendChild(el("b",null,"Stock"));c.appendChild(el("p","note","Turn on tracking for goods you want counted. Online orders and counter sales both reduce the same count, and customers see sold-out goods. Goods you don't track are always available."));
  if(!s.items.length)c.appendChild(el("p","note","Add goods under My shop first."));
  s.items.forEach(function(i){var r=el("div","st");r.appendChild(el("b",null,i.name+" · "+i.unit));
    if(i.stock===null){var n=inp("number","How many in stock","","Stock count");r.appendChild(n);r.appendChild(btn("Track","sec sm",function(){api("PUT","/owner/stock/"+i.id,{set:parseInt(n.value,10)}).then(loadStock,err)}))}
    else{r.appendChild(el("span","pst"+(i.isLow?" low":""),i.stock+" in stock"));
      var a=inp("number","+ add","","Add stock");r.appendChild(a);r.appendChild(btn("Add","sec sm",function(){api("PUT","/owner/stock/"+i.id,{add:parseInt(a.value,10),note:"Restock"}).then(loadStock,err)}));
      var d=el("details","opt");d.appendChild(el("summary",null,"More"));var ss=inp("number","Correct count to","","Set count"),lw=inp("number","Warn at or below",i.low,"Low level"),co=inp("number","Buying price (optional)",i.cost==null?"":i.cost,"Buying price");
      d.appendChild(ss);d.appendChild(btn("Set count","sec sm",function(){api("PUT","/owner/stock/"+i.id,{set:parseInt(ss.value,10),note:"Correction"}).then(loadStock,err)}));d.appendChild(lw);d.appendChild(co);
      d.appendChild(btn("Save levels","sec sm",function(){api("PUT","/owner/stock/"+i.id,{low:parseInt(lw.value,10)||0,cost:co.value===""?null:parseInt(co.value,10)}).then(function(){toast("Saved");loadStock()},err)}));
      d.appendChild(btn("Stop tracking","sec sm dng",function(){api("PUT","/owner/stock/"+i.id,{track:false}).then(loadStock,err)}));r.appendChild(d)}
    c.appendChild(r)});p.appendChild(c);
  var h=el("div","card");h.appendChild(el("b",null,"Recent changes"));if(!s.moves.length)h.appendChild(el("p","note","Nothing yet."));
  s.moves.forEach(function(m){h.appendChild(el("p","note",new Date(m.created).toLocaleDateString("en-KE",{timeZone:"Africa/Nairobi",day:"numeric",month:"short"})+" · "+m.item+" "+(m.delta>0?"+":"")+m.delta+" → "+(m.after_q==null?"–":m.after_q)+" ("+({sale:"counter sale",online:"online order",restock:"restock",adjust:"correction",start:"started",cancel:"order cancelled",void:"sale cancelled",untrack:"tracking off"}[m.kind]||m.kind)+")"))});p.appendChild(h)},err)}

/* ---- reports ---- */
function loadRep(day){api("GET","/owner/report?from="+day+"&to="+day).then(function(r){R=r;var p=clear($("pRep")),c=el("div","card");c.appendChild(el("b",null,"Sales report"));
  var d=inp("date","",r.from,"Day");d.max=today();d.onchange=function(){if(d.value)loadRep(d.value)};c.appendChild(d);
  var g=el("div","kg");[["Sales",fmt(r.gross)],["Number of sales",String(r.count)],["Cash",fmt(r.cash)],["M-Pesa",fmt(r.mpesa)],["On credit",fmt(r.creditSold)],["Discounts",fmt(r.discounts)]].forEach(function(k){var x=el("div","k");x.appendChild(el("small",null,k[0]));x.appendChild(el("b",null,k[1]));g.appendChild(x)});c.appendChild(g);
  if(r.profit!==null)c.appendChild(el("p","note","Profit: "+fmt(r.profit)+(r.profitNote?" ("+r.profitNote+")":"")));
  if(r.online.orders)c.appendChild(el("p","note","Also today: "+r.online.orders+" online orders worth "+fmt(r.online.goods)+" in goods."));
  p.appendChild(c);
  var t=el("div","card");t.appendChild(el("b",null,"Best sellers"));if(!r.top.length)t.appendChild(el("p","note","No sales on this day."));r.top.forEach(function(x){t.appendChild(el("p","note",x.qty+" × "+x.name+(x.unit?" ("+x.unit+")":"")+" · "+fmt(x.revenue)))});p.appendChild(t);
  var o=el("div","card");o.appendChild(el("b",null,"Customers who owe you · "+fmt(r.owedTotal)));if(!r.owedByCustomers.length)o.appendChild(el("p","note","Nobody owes you."));r.owedByCustomers.forEach(function(x){o.appendChild(el("p","note",x.name+(x.phone?" · "+x.phone:"")+" · "+fmt(x.owes)))});p.appendChild(o);
  var l=el("div","card");l.appendChild(el("b",null,"Low stock"));if(!r.lowStock.length)l.appendChild(el("p","note","Nothing is running low."));r.lowStock.forEach(function(x){l.appendChild(el("p","note",x.name+" ("+x.unit+"): "+x.stock+" left"))});p.appendChild(l)},err)}
})();
