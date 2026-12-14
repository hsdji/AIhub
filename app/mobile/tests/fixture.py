"""Local mobile protocol fixture. Never reads real accounts or contacts production."""
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
import json, time, copy, uuid
stopped=set()
attachment_failures=set()
def resume_record(title, text):
    return {'id':str(uuid.uuid4()),'title':title,'rawText':text,'analysis':None,'improvedText':None,'adopted':[],'market':'','match':None,'suggestionStates':{},'status':'parsed','error':'','updatedAt':'2026-11-18','preferences':{'revision':0}}
web_resume=resume_record('网页已有简历','网页已有的简历原文');web_resume['id']='resume-web'
resumes={'resume-web':web_resume}
def resume_summary(r):return {'id':r['id'],'title':r['title'],'status':r['status'],'score':r['analysis']['score'] if r['analysis'] else None,'updatedAt':r['updatedAt']}
def analysis():return {'summary':'简历总结','score':82,'strengths':['项目经验'],'weaknesses':['缺少量化'],'marketInsights':['岗位趋势'],'keywords':['Swift'],'suggestions':[{'id':'impact','category':'成果量化','title':'量化成果','detail':'补充指标','example':'提升20%'}]}
jobs=[{'id':'job-fixture','title':'移动开发','company':'测试公司','salary':'20-30K','location':'上海','score':88,'reason':'技能匹配','description':'负责移动客户端研发','strengths':['Swift'],'gaps':['量化成果'],'url':'https://example.com/jobs/fixture'}]

class Handler(BaseHTTPRequestHandler):
    def log_message(self,*args): pass
    def reply(self, status, obj, cookie=None):
        data=json.dumps(obj,ensure_ascii=False).encode()
        self.send_response(status);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(data)))
        if cookie:self.send_header('Set-Cookie',cookie)
        self.end_headers();self.wfile.write(data)
    def do_GET(self):
        if self.path=='/api/auth/status':return self.reply(200,{'needsSetup':False,'registrationEnabled':False})
        if self.path=='/api/missing':return self.reply(404,{'error':'服务器尚未提供此功能，请升级 AI Hub 服务端'})
        if self.headers.get('Cookie')!='aihub_session=fixture':return self.reply(401,{'error':'登录已过期'})
        if self.path=='/workbench-test':
            page=b'<html><head><title>loading</title></head><body><script>fetch("/api/auth/me").then(r=>r.json()).then(r=>document.title=r.user.username);</script>workbench fixture</body></html>'
            self.send_response(200);self.send_header('Content-Type','text/html');self.send_header('Content-Length',str(len(page)));self.end_headers();self.wfile.write(page);return
        if self.path=='/api/auth/me':return self.reply(200,{'user':{'username':'demo','isAdmin':False}})
        if self.path=='/api/knowledge-bases':return self.reply(200,{'items':[{'id':'kb-fixture','name':'学习与灵感','doc_count':2}]})
        if self.path=='/api/skills':return self.reply(200,{'items':[{'id':'skill-fixture','name':'文档处理','enabled':True,'type':'pdf','description':'生成文档与报告'},{'id':'skill-disabled','name':'已停用技能','enabled':False}]})
        if self.path=='/api/resumes':return self.reply(200,{'items':[resume_summary(r) for r in list(resumes.values())]})
        if self.path=='/api/jobs/boss/status':return self.reply(200,{'hasCookie':True,'cities':[{'label':'北京','code':'101010100'},{'label':'上海','code':'101020100'}]})
        if self.path.startswith('/api/jobs?'):return self.reply(200,{'items':jobs})
        if self.path.startswith('/api/resumes/'):
            parts=self.path.split('/');r=resumes.get(parts[3])
            if not r:return self.reply(404,{'error':'简历不存在'})
            if len(parts)>4:
                data=(b'%PDF-1.4 fixture' if parts[4]=='export.pdf' else (r['improvedText'] or r['rawText']).encode())
                self.send_response(200);self.end_headers();self.wfile.write(data);return
            return self.reply(200,{'resume':r})
        if self.path=='/api/conversations':return self.reply(200,{'items':[]})
        return self.reply(200,{'items':[]})
    def do_DELETE(self):
        if self.headers.get('Cookie')!='aihub_session=fixture':return self.reply(401,{'error':'登录已过期'})
        if self.path.startswith('/api/resumes/'):resumes.pop(self.path.split('/')[3],None)
        return self.reply(200,{'ok':True})
    def do_POST(self):
        raw=self.rfile.read(int(self.headers.get('Content-Length','0')))
        body=json.loads(raw or b'{}') if 'multipart/form-data' not in self.headers.get('Content-Type','') else {}
        if self.path=='/api/auth/login':
            if body.get('password')!='fixture-password':return self.reply(401,{'error':'账号或密码错误'})
            return self.reply(200,{'user':{'username':'demo','isAdmin':False}},'aihub_session=fixture; HttpOnly; Path=/')
        if self.headers.get('Cookie')!='aihub_session=fixture':return self.reply(401,{'error':'登录已过期'})
        if self.path=='/api/resumes' or self.path=='/api/resumes/upload':
            r=resume_record(body.get('title','上传简历'),body.get('content','上传简历内容'));resumes[r['id']]=r;return self.reply(201,{'resume':r})
        if self.path.startswith('/api/resumes/'):
            parts=self.path.split('/');r=resumes.get(parts[3])
            if not r:return self.reply(404,{'error':'简历不存在'})
            if parts[4]=='preferences':
                current=r.get('preferences',{'revision':0})
                if body.get('revision',0)!=current['revision']:return self.reply(409,{'error':'草稿已在其他端更新，请刷新'})
                r['preferences']={**body,'revision':current['revision']+1};return self.reply(200,{'resume':r})
            if parts[4]=='analyze':r.update({'analysis':analysis(),'market':body.get('market',''),'status':'analyzed','suggestionStates':{}});return self.reply(200,{'analysis':r['analysis'],'status':'analyzed'})
            if parts[4]=='improve':r.update({'improvedText':'# 优化简历\n'+body.get('targetRole','')+'\n重写指标','adopted':body.get('suggestionIds',[])});return self.reply(200,{'improvedText':r['improvedText']})
            if parts[4]=='match':
                if len(body.get('jobDescription',''))<10:return self.reply(400,{'error':'职位描述至少10字'})
                r['match']={'jobTitle':body.get('jobTitle'),'jobDescription':body.get('jobDescription'),'score':88,'verdict':'适合','matched':['Swift'],'gaps':['经验'],'keywords':['移动开发'],'advice':['补充成果']};return self.reply(200,{'match':r['match']})
            if parts[4]=='suggestions':
                current=copy.deepcopy(r['analysis']['suggestions'][0]);current['detail']='按评价重写：'+body.get('feedback','')
                state={'feedback':body.get('feedback',''),'current':current,'history':[{'at':'2026-11-18','feedback':body.get('feedback',''),'suggestion':r['analysis']['suggestions'][0]}]};r['suggestionStates'][parts[5]]=state;return self.reply(200,{'state':state})
        if self.path=='/api/jobs/search':return self.reply(200,{'items':jobs,'fetched':1})
        if self.path=='/api/jobs/boss/cookie':return self.reply(200,{'hasCookie':True})
        if self.path=='/api/auth/logout':return self.reply(200,{'ok':True},'aihub_session=; Path=/; Max-Age=0')
        if self.path=='/api/chat/attachments':
            time.sleep(.3)
            key=next((value for value in [b'fail-once-ios',b'fail-once-android'] if value in raw),None)
            if key and key not in attachment_failures:
                attachment_failures.add(key);return self.reply(503,{'error':'附件解析暂时不可用，请重试'})
            return self.reply(201,{'name':'笔记.txt','text':'附件内容：测试资料'})
        if self.path=='/api/chat/stop':
            stopped.add(body.get('messageId'));return self.reply(200,{'stopped':[body.get('messageId')]})
        if self.path=='/api/ocr':
            time.sleep(.35);return self.reply(201,{'status':'ready','text':'照片识别文字','warning':''})
        if self.path=='/api/knowledge-bases/kb-fixture/documents':return self.reply(201,{'id':'doc-fixture','status':'pending'})
        if self.path=='/api/chat/stream':
            self.send_response(200);self.send_header('Content-Type','text/event-stream');self.send_header('Connection','close');self.end_headers()
            stopped.discard('answer-fixture')
            if body.get('message')=='slow-meta':time.sleep(.4)
            events=[{'type':'meta','conversationId':'conversation-fixture','assistantId':'answer-fixture'},{'type':'reasoning','content':'模型返回的思考测试内容'},{'type':'delta','content':'你好，'},{'type':'delta','content':'这是原生 App 流式回答。'}]
            if body.get('message')=='OCR_AUTO_TEST':events.append({'type':'delta','content':'旧会话泄漏' if body.get('conversationId') else '独立新会话'})
            if body.get('message')=='long-answer':events=[{'type':'meta','conversationId':'conversation-fixture','assistantId':'answer-fixture'},{'type':'delta','content':'当前回答内容\n'*180}]+[{'type':'delta','content':'持续生成内容\n'*5}]*60
            if body.get('message','').startswith('分析任务：'):events.append({'type':'delta','content':'分析测试：skills='+','.join(body.get('skillIds',[]))+';thinking='+str(body.get('thinking'))})
            if body.get('message') in ['slow','slow-meta']: events += [{'type':'delta','content':'后续输出'}]*30
            if body.get('message')!='interrupt':events.append({'type':'done','status':'done'})
            for event in events:
                if body.get('message') in ['slow','slow-meta','long-answer'] and 'answer-fixture' in stopped:break
                try:self.wfile.write(('data: '+json.dumps(event,ensure_ascii=False)+'\r\n\r\n').encode());self.wfile.flush();time.sleep(.1 if body.get('message') in ['slow','slow-meta','long-answer'] else .02)
                except (BrokenPipeError,ConnectionResetError):break
            self.close_connection=True;return
        return self.reply(200,{'ok':True})
if __name__=='__main__':ThreadingHTTPServer(('0.0.0.0',3197),Handler).serve_forever()
