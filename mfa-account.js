"use strict";
(function(){
 const $=id=>document.getElementById(id),model=window.RADAR_MFA_MODEL;
 const sb=typeof window.getRadarSupabaseClient==="function"?window.getRadarSupabaseClient():null;
 let factor=null,pending=null,user=null,seq=0;
 const msg=t=>{if($("mfaMsg"))$("mfaMsg").textContent=t||""};
 const clearSecret=()=>{const q=$("mfaQr"),s=$("mfaSecret");if(q){q.removeAttribute("src");q.classList.add("hidden")}if(s)s.value="";$("mfaEnrollForm")?.classList.add("hidden");pending=null};
 async function refresh(){
  if(!$("mfaStatus"))return;const mine=++seq;
  if(!sb?.auth?.mfa){$("mfaStatus").textContent="التحقق بخطوتين غير متاح في هذه النسخة.";return}
  const {data:session}=await sb.auth.getSession();user=session?.session?.user||null;
  if(!user){$("mfaStatus").textContent="سجّل الدخول لإدارة التحقق بخطوتين.";return}
  const [{data,error},{data:aal}] = await Promise.all([sb.auth.mfa.listFactors(),sb.auth.mfa.getAuthenticatorAssuranceLevel()]);
  if(mine!==seq)return;
  if(error){$("mfaStatus").textContent="تعذر فحص عوامل التحقق الآن.";return}
  factor=model.verifiedTotp(data);
  $("mfaStatus").textContent=factor?"التحقق بخطوتين مفعّل بعامل TOTP موثق.":"التحقق بخطوتين غير مفعّل بعد.";
  $("mfaAal").textContent="مستوى الجلسة الحالي: "+model.aalLabel(aal?.currentLevel)+(aal?.nextLevel&&aal.nextLevel!==aal.currentLevel?" — الخطوة التالية "+model.aalLabel(aal.nextLevel):"");
  $("mfaStart").classList.toggle("hidden",Boolean(factor));
  $("mfaUnenroll").classList.toggle("hidden",!factor);
  $("mfaChallengeStart").classList.toggle("hidden",!(factor&&aal?.currentLevel!=="aal2"));
 }
 async function verify(id,code){
  const ch=await sb.auth.mfa.challenge({factorId:id});if(ch.error)throw ch.error;
  const v=await sb.auth.mfa.verify({factorId:id,challengeId:ch.data.id,code:model.cleanCode(code)});if(v.error)throw v.error;
 }
 $("mfaStart")?.addEventListener("click",async()=>{msg("");try{
  const {data}=await sb.auth.mfa.listFactors();
  for(const f of data?.totp||[])if(f.status!=="verified")await sb.auth.mfa.unenroll({factorId:f.id}).catch(()=>null);
  const {data:enroll,error}=await sb.auth.mfa.enroll({factorType:"totp",friendlyName:"Scholarship Radar"});
  if(error)throw error;pending=enroll.id;
  if(enroll.totp?.qr_code){$("mfaQr").src=enroll.totp.qr_code;$("mfaQr").classList.remove("hidden")}
  $("mfaSecret").value=enroll.totp?.secret||"";
  $("mfaEnrollForm").classList.remove("hidden");$("mfaEnrollCode").focus();
 }catch{clearSecret();msg("تعذر بدء التفعيل الآن. حاول مرة أخرى.")}});
 $("mfaCancel")?.addEventListener("click",async()=>{const id=pending;clearSecret();if(id)await sb.auth.mfa.unenroll({factorId:id}).catch(()=>null);msg("أُلغي التفعيل غير المكتمل.")});
 $("mfaEnrollForm")?.addEventListener("submit",async e=>{e.preventDefault();const code=$("mfaEnrollCode").value;if(!model.validCode(code)){msg("اكتب رمزًا من 6 أرقام.");return}
  try{await verify(pending,code);$("mfaEnrollCode").value="";clearSecret();msg("تم تفعيل التحقق بخطوتين ورفع الجلسة إلى AAL2.");await refresh()}catch{msg("الرمز غير صحيح أو انتهت صلاحيته. حاول برمز جديد.")}});
 $("mfaChallengeStart")?.addEventListener("click",()=>{$("mfaChallengeForm").classList.remove("hidden");$("mfaChallengeCode").focus()});
 $("mfaChallengeForm")?.addEventListener("submit",async e=>{e.preventDefault();const code=$("mfaChallengeCode").value;if(!factor||!model.validCode(code)){msg("اكتب رمزًا من 6 أرقام.");return}
  try{await verify(factor.id,code);$("mfaChallengeCode").value="";$("mfaChallengeForm").classList.add("hidden");msg("اكتمل التحقق، والجلسة الآن AAL2.");await refresh()}catch{msg("الرمز غير صحيح أو انتهت صلاحيته. حاول برمز جديد.")}});
 $("mfaUnenroll")?.addEventListener("click",async()=>{if(!factor)return;if(!confirm("إلغاء عامل التحقق بخطوتين؟"))return;
  try{const {error}=await sb.auth.mfa.unenroll({factorId:factor.id});if(error)throw error;msg("أُلغي عامل التحقق.");await refresh()}catch{msg("تعذر إلغاء العامل الآن. قد تحتاج جلسة AAL2 أولًا.")}});
 document.addEventListener("visibilitychange",()=>{if(document.hidden)clearSecret()});
 sb?.auth?.onAuthStateChange(()=>refresh());refresh();
})();
