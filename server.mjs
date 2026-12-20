import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomInt } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createRoom, joinRoom, action, view, tick } from './engine.mjs';

const rooms=new Map();
const publicDir=new URL('./public/',import.meta.url);
const files=new Map([['/','index.html'],['/index.html','index.html'],['/style.css','style.css'],
  ['/app.js','app.js'],['/data.js','data.js'],['/art.js','art.js'],
  ['/engine.js','engine.js'],['/peer.js','peer.js']]);
const types={html:'text/html; charset=utf-8',css:'text/css; charset=utf-8',js:'text/javascript; charset=utf-8'};
function roomCode(){
  let code;
  do{code=String(randomInt(100000,1000000));}while(rooms.has(code));
  return code;
}
function send(res,status,data){
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
  res.end(JSON.stringify(data));
}
async function body(req){
  let text='';
  for await(const chunk of req){text+=chunk;if(text.length>8192)throw Error('요청이 너무 커요.');}
  return text?JSON.parse(text):{};
}
const server=http.createServer(async(req,res)=>{
  try{
    const url=new URL(req.url,'http://localhost');
    if(url.pathname.startsWith('/api/')){
      if(req.method!=='POST'){send(res,405,{error:'POST 요청이 필요해요.'});return;}
      const data=await body(req);
      if(url.pathname==='/api/list'){
        const list=[...rooms.values()].filter(r=>r.publicRoom&&r.phase==='lobby'&&Date.now()-r.updated<30000)
          .map(r=>({code:r.code,created:r.created})).sort((a,b)=>b.created-a.created);
        send(res,200,{rooms:list});return;
      }
      if(url.pathname==='/api/create'){
        const code=roomCode(),room=createRoom(code);rooms.set(code,room);
        room.publicRoom=data.publicRoom!==false;room.created=Date.now();
        send(res,200,{token:room.players[0].token,state:view(room,0)});return;
      }
      const room=rooms.get(String(data.code||'').toUpperCase());
      if(!room){send(res,404,{error:'방을 찾을 수 없어요.'});return;}
      if(url.pathname==='/api/join'){
        if(room.phase==='lobby'&&Date.now()-room.updated>=30000){rooms.delete(room.code);send(res,404,{error:'방장이 나간 방이에요.'});return;}
        joinRoom(room);send(res,200,{token:room.players[1].token,state:view(room,1)});return;
      }
      const side=room.players.findIndex(p=>p.token===data.token);
      if(side<0){send(res,403,{error:'이 방에 참가한 플레이어가 아니에요.'});return;}
      room.updated=Date.now();
      if(url.pathname==='/api/leave'){
        if(side===0&&room.phase==='lobby')rooms.delete(room.code);
        send(res,200,{ok:true});return;
      }
      if(url.pathname==='/api/action')action(room,side,data.action||{});
      else if(url.pathname==='/api/state')tick(room);
      else{send(res,404,{error:'요청을 찾을 수 없어요.'});return;}
      send(res,200,{state:view(room,side)});return;
    }
    const file=files.get(url.pathname);
    if(req.method!=='GET'||!file){res.writeHead(404);res.end('Not found');return;}
    const content=await readFile(new URL(file,publicDir));
    res.writeHead(200,{'Content-Type':types[file.split('.').pop()],'Cache-Control':'no-cache'});res.end(content);
  }catch(e){send(res,400,{error:e instanceof SyntaxError?'요청을 읽을 수 없어요.':e.message});}
});
setInterval(()=>{
  const now=Date.now();
  for(const [code,room] of rooms){
    tick(room);
    if(now-room.updated>2*60*60*1000)rooms.delete(code);
  }
},250).unref();
const port=Number(process.env.PORT||3000);
server.listen(port,'0.0.0.0',()=>{
  const address='http://localhost:'+server.address().port;
  console.log('Pixel Arena  '+address);
  if(process.argv.includes('--open')&&process.platform==='win32'){
    execFile('cmd.exe',['/c','start','',address],error=>{
      if(error)console.log('브라우저에서 '+address+' 을 여세요.');
    });
  }
});
export { server };
