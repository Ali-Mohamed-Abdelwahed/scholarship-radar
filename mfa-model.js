"use strict";
(function(root,factory){const api=factory();if(typeof module!=="undefined"&&module.exports)module.exports=api;root.RADAR_MFA_MODEL=api;})(typeof window!=="undefined"?window:globalThis,function(){
 const cleanCode=v=>String(v||"").replace(/\D/g,"").slice(0,6);
 const validCode=v=>/^\d{6}$/.test(cleanCode(v));
 const verifiedTotp=factors=>(factors?.totp||factors||[]).find(f=>f.factor_type==="totp"&&f.status==="verified")||(factors?.totp||[]).find(f=>f.status==="verified")||null;
 const aalLabel=aal=>aal==="aal2"?"AAL2 — تحقق بخطوتين مكتمل":aal==="aal1"?"AAL1 — كلمة السر فقط":"غير معروف";
 const ownerGate=(status,aal)=>Boolean(status?.is_owner_role)&&(status?.is_owner_aal2===true||aal==="aal2")?"pass":Boolean(status?.is_owner_role)?"aal1_fail":"not_owner";
 return{cleanCode,validCode,verifiedTotp,aalLabel,ownerGate};
});
