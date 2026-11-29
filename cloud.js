import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, signInWithEmailAndPassword, onAuthStateChanged, signOut, setPersistence, browserSessionPersistence } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { getDatabase, ref, onValue, set, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";
const app = initializeApp({apiKey:"AIzaSyChDZlrF1ktyWHFFxhpkPT7kYIx7qzBYZ8",authDomain:"thermal-control.firebaseapp.com",databaseURL:"https://thermal-control-default-rtdb.firebaseio.com",projectId:"thermal-control",appId:"1:177011243324:web:47b39b19ae94eeb6ba8639"});
const auth=getAuth(app), db=getDatabase(app), owner="PWdx9dDC4Chjg58LcYZg3AtbHeQ2";
const $=id=>document.getElementById(id), buttons=[...document.querySelectorAll("[data-mode]")];
let unsub=null, status=null, dbConnected=false, offset=0, pending=false;
function say(s){$("message").textContent=s;}
function draw(){
 const age=status&&typeof status.timestamp==="number"?Date.now()+offset-status.timestamp:Infinity;
 const live=dbConnected&&age>=-3000&&age<=30000;
 $("online").textContent=live?"Pico online":"Pico offline / waiting";
 $("reading").textContent=live&&typeof status.temperature==="number"?status.temperature.toFixed(2):"--.-";
 for(const name of ["heater","fan"]){$(""+name).textContent=live&&typeof status[name]==="boolean"?(status[name]?"ON":"OFF"):"UNKNOWN";}
 $("detail").textContent=!live?"No recent Pico data.":status.hardware_enabled===true?"Relay test mode only.":"Read-only sensor test. Relay controls locked.";
 for(const b of buttons)b.disabled=!(live&&status.hardware_enabled===true&&auth.currentUser?.uid===owner)||pending;
}
onValue(ref(db,".info/connected"),s=>{dbConnected=s.val()===true;draw();});
onValue(ref(db,".info/serverTimeOffset"),s=>{offset=Number(s.val())||0;});
$("login").addEventListener("submit",async e=>{e.preventDefault();try{await setPersistence(auth,browserSessionPersistence);await signInWithEmailAndPassword(auth,$("email").value,$("password").value);$("password").value="";}catch(err){say("Sign-in failed: "+err.code);}});
$("logout").onclick=()=>signOut(auth);
onAuthStateChanged(auth,user=>{
 if(unsub){unsub();unsub=null;}status=null;
 const allowed=user?.uid===owner;
 $("login").hidden=!!allowed;$("cloud").hidden=!allowed;$("logout").hidden=!allowed;
 if(!allowed){say(user?"Account is not authorized.":"Sign in with your dashboard account.");if(user)signOut(auth);draw();return;}
 say("Signed in. Waiting for Pico telemetry.");
 unsub=onValue(ref(db,"devices/pico01/status"),s=>{status=s.val();draw();},err=>{status=null;draw();say("Database access failed: "+err.code);});
});
for(const b of buttons)b.onclick=async()=>{if(b.disabled)return;pending=true;draw();try{await set(ref(db,"devices/pico01/command"),{mode:b.dataset.mode,timestamp:serverTimestamp()});say("Command sent; waiting for device status.");}catch(err){say("Command failed: "+err.code);}finally{pending=false;draw();}};
setInterval(draw,1000);
