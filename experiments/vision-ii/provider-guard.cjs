'use strict';

// Copy only allowlisted aggregate diagnostics out of SDK events. Do not log
// WebSocket close reasons, error messages, headers, responses or request URLs.
function classify(event) {
  const code=event?.error?.code??event?.code;
  const detail=[event?.error?.status,event?.error?.message,event?.reason,event?.message].join(' ');
  const quota=Number(code)===429 || /quota|resource.exhausted|rate.limit|\b429\b/i.test(detail);
  return {cause:quota?'quota':'provider',...(Number.isInteger(code)?{code}:{})};
}
function guard(summary,revoke) {
  let failed=false;
  return event=>{
    if(failed) return;
    failed=true;
    Object.assign(summary,classify(event));
    revoke();
  };
}
module.exports={guard};
