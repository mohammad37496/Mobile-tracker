import { hashOwnerPassword } from '../http/owner-password-auth.mjs';

if(!process.stdin.isTTY||typeof process.stdin.setRawMode!=='function'){
  process.stderr.write('Run this command in an interactive terminal so the password is not echoed.\n');
  process.exitCode=2;
}else{
  process.stdout.write('Enter a new owner password (12-1024 characters): ');
  process.stdin.setRawMode(true);process.stdin.resume();
  let password='',finished=false;
  const finish=(cancelled=false)=>{
    if(finished)return;finished=true;process.stdin.setRawMode(false);process.stdin.pause();process.stdout.write('\n');
    if(cancelled){process.stderr.write('Cancelled.\n');process.exitCode=2;return;}
    try{process.stdout.write(hashOwnerPassword(password)+'\n');}catch{process.stderr.write('Password must contain 12-1024 characters.\n');process.exitCode=2;}
    password='';
  };
  process.stdin.on('data',chunk=>{
    for(const char of chunk.toString('utf8')){
      if(char==='\u0003'){finish(true);return;}
      if(char==='\r'||char==='\n'){finish();return;}
      if(char==='\u007f'||char==='\b'){password=password.slice(0,-1);continue;}
      if(char>=' '&&char<='~'&&password.length<1024)password+=char;
    }
  });
}
