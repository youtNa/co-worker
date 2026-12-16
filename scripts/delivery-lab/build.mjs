// Local synthetic V8 exercise. No connector, user data or publication.
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {join,resolve} from 'node:path';
import assert from 'node:assert/strict';

const [version, output] = process.argv.slice(2);
assert(['sample','v1','v2'].includes(version));
const sample=version==='sample';
const runtime=process.env.RUNTIME||join(process.env.HOME,'.cache/codex-runtimes/codex-primary-runtime/dependencies');
const tools=join(process.env.SLIDES_SKILL,'container_tools');
const py=join(runtime,'python/bin/python3');
process.env.RUNTIME_NODE_MODULES=join(runtime,'node/node_modules');
const {importRuntimeModule}=await import(pathToFileURL(join(tools,'runtime_helpers.mjs')));
const {Presentation,PresentationFile,FileBlob}=await importRuntimeModule('@oai/artifact-tool');
const {makeSpeakerNotesParagraphs,finalizePresentation,applyPresentationChartFont}=await import(pathToFileURL(join(tools,'artifact_tool_utils.mjs')));
const {defineLayoutSlot,fillLayoutSlot}=await import(pathToFileURL(join(tools,'native_layout_slots.mjs')));
const workspaceDir=fs.mkdtempSync('/private/tmp/library-test-');
console.log(workspaceDir);
const out=join(workspaceDir,'out');
fs.mkdirSync(out);
const family='Hiragino Sans GB';
const fontPolicy={basis:'design',families:[family]};
function createPresentation(){
  const p=Presentation.create({slideSize:{width:1280,height:720}});
  const ink='#143660';
  const style=(size,bold=false)=>({typeface:family,fontSize:size+'pt',bold,color:ink});
  function slot(layout,index,name,left,top,width,height,size,bold=false){
    return defineLayoutSlot(layout,{name,type:name==='Title'?'title':'body',index,position:{left,top,width,height},
      style:{...style(size,bold),verticalAlignment:'middle'}});
  }
  function page(layout,items,cue,source){
    const s=p.slides.add({layoutId:layout.id});
    s.background.fill='#FAF7EE';
    for(const [field,line] of items)fillLayoutSlot(s,field,line);
    s.speakerNotes.text=makeSpeakerNotesParagraphs({cues:[cue],sources:[source]});
    return s;
  }
  const body=p.layouts.add('馆长交流');
  const head=slot(body,0,'Title',78,53,1124,94,33,true);
  const rows=[0,1,2].map((i)=>[
    slot(body,i*2+1,'Panel heading',78,192+i*145,225,106,23,true),
    slot(body,i*2+2,'Detail '+i,315,192+i*145,882,106,21)
  ]);
  function processPage(title,lines,cue,ref){
    page(body,[[head,title],...lines.flatMap(([a,b],i)=>[[rows[i][0],a],[rows[i][1],b]])],cue,ref);
  }
  if(!sample){
    const cover=p.layouts.add('文字封面');
    const title=slot(cover,0,'Title',78,225,1124,128,53,true);
    const subtitle=slot(cover,1,'Subtitle',78,365,1124,85,24);
    page(cover,[[title,'两家图书馆的跨馆还书试点'],[subtitle,'从服务台登记到夜间转运']],
      '一本书在另一家图书馆归还后，馆员如何把它送回原馆？','馆员访谈 K1，试点范围及处理流程。');
  }
  processPage('馆员扫码后，系统打印归属馆标签',[
    ['服务台收书','过去馆员手写转运单，试点期间改为逐册扫码。'],
    ['识别失败','系统认不出这本书时，馆员把它记入人工登记簿。'],
    ['夜间转运','过去每晚按归属馆分箱。试点期间仍由原班车运书。']
  ],'读者在别的馆还书时，服务台如何确认这本书应送回哪一馆？','馆员访谈 K1，服务台登记和夜间转运。');
  if(!sample){
    const data=p.layouts.add('两周比较');
    const heading=slot(data,0,'Title',78,53,1124,94,33,true);
    const sub=slot(data,1,'Subtitle',78,147,1124,62,18);
    const footer=slot(data,2,'Source',78,646,1124,41,11);
    const result=page(data,[
      [heading,'两馆的人工补录率下降了 10 个百分点'],
      [sub,'两周客流不同，无法单独衡量新流程的影响，也无法据此推算节省了多少工时'],
      [footer,'数据来自两馆签字汇总表。跨馆归还的图书按每册首次登记统计。']
    ],'馆员还要处理识别失败的书。要判断工作量如何变化，还需要记录每册的处理时间。','两馆签字汇总表 K2，试点前一周和试点周。研究员说明 K3，缺少工时记录。');
    const chart=result.charts.add('bar',{
      position:{left:105,top:240,width:1055,height:366},
      barOptions:{direction:'column',grouping:'clustered',gapWidth:160},
      categories:['试点前一周（240 册）','试点周（300 册）'],
      series:[{name:'人工补录率',values:[60/240,45/300],valuesFormatCode:'0%',fill:ink}],
      hasLegend:false,
      dataLabels:{showValue:true,position:'outEnd',textStyle:style(20,true),numberFormatCode:'0%',numberFormatSourceLinked:false},
      xAxis:{textStyle:style(17)},
      yAxis:{min:0,max:0.30,majorUnit:0.1,numberFormatCode:'0%',textStyle:style(16),majorGridlines:{style:'solid',fill:'#D4D8DC',width:1}}
    });
    applyPresentationChartFont(chart,{fontFamily:family});
    processPage('本馆试点前，需要先确认哪些条件？',[
      ['归属馆编码','各馆是否使用统一的编码来标明每本书的归属馆？'],
      ['现场打印','服务台是否配有能现场打印归属馆标签的打印机？'],
      ['漏扫处理','如果有书漏扫，谁负责跟进？']
    ],'可以拿一本跨馆归还的书在服务台走一遍流程，请当班馆员说明漏扫时找谁处理。','馆长批注 K4，其他馆试点前的三项条件。');
  }
  return p;
}
const original=resolve(output,'v1/library.pptx');
async function revise(){
  const p=await PresentationFile.importPptx(await FileBlob.load(original));
  function change(page,lines){
    const fields=p.slides.items[page-1].shapes.items;
    assert.equal(lines.length,fields.length);
    lines.forEach((line,i)=>{
      assert.equal(fields[i].name,i===0?'Title':i%2?'Panel heading':'Detail '+(i/2-1));
      fields[i].text.replace(fields[i].text.toString(),line);
    });
  }
  change(2,[
    '我们一天怎样处理跨馆还书？',
    '收书扫码','读者把书交到服务台，我们就逐册扫码。',
    '登记归属馆','系统打印归属馆标签。认不出的书，我们记入人工登记簿。',
    '夜间转运','到了晚上，我们仍用原来的班车把书送回去。'
  ]);
  change(4,[
    '请馆长拿一本跨馆归还的书，现场试一试',
    '比对编码','请两馆各自查一下，这本书的归属馆编码一致吗？',
    '试打标签','现在扫一下这本书，服务台的打印机能打出归属馆标签吗？',
    '模拟漏扫','假设这本书漏扫了，当班馆员该找谁负责处理？'
  ]);
  return p;
}
const p=version==='v2'?await revise():createPresentation();
const candidatePath=join(workspaceDir,'draft.pptx'), finalPath=join(out,'library.pptx');
await (await PresentationFile.exportPptx(p)).save(candidatePath);
if(version==='v2')execFileSync(py,['-B',join(import.meta.dirname,'preserve.py'),original,candidatePath,'2','4']);
else if(!sample)execFileSync(py,[join(import.meta.dirname,'workbook.py'),candidatePath,family]);
await finalizePresentation({workspaceDir,candidatePath,finalPath,pythonExecutable:py,fontPolicy,
  integrityValidatorPath:join(tools,'inspect_presentation_package_integrity.py'),
  layoutValidatorPath:join(tools,'inspect_presentation_layout_geometry.py'),
  layoutArgs:['--expected-slide-size-emu','12192000,6858000','--validate-bullet-geometry'],
  requiredNativeChartOwnerSlides:sample?[]:[3],requiredEmbeddedWorkbookChartOwnerSlides:sample?[]:[3],
  explicitTotalSlideCount:sample?1:4,verifyArtifactToolImport:true,receiptPath:join(workspaceDir,'receipt.json')});
const fonts=join(workspaceDir,'fonts.conf');
fs.writeFileSync(fonts,'<fontconfig><dir>/System/Library/Fonts</dir><cachedir>'+workspaceDir+'/fontcache</cachedir></fontconfig>');
execFileSync(join(runtime,'bin/override/soffice'),['-env:UserInstallation='+pathToFileURL(join(workspaceDir,'office')).href,
  '--headless','--convert-to','pdf','--outdir',workspaceDir,finalPath],{timeout:90000,env:{...process.env,FONTCONFIG_FILE:fonts,XDG_CACHE_HOME:workspaceDir}});
execFileSync(py,['-c',String.raw`
import pypdfium2,sys
from zipfile import ZipFile
pdf=pypdfium2.PdfDocument('library.pdf')
assert len(pdf)==int(sys.argv[1])
with ZipFile('out/library.pptx') as z:
    for i,page in enumerate(pdf,1):
        notes=z.read(f'ppt/notesSlides/notesSlide{i}.xml').decode()
        assert 'Notes' in notes and 'Sources' in notes and 'buChar' in notes
        img=page.render(scale=4/3).to_pil()
        assert len(img.getcolors(200000))>10
        img.save(f'out/page-{i}.png')
`,sample?'1':'4'],{cwd:workspaceDir,stdio:'inherit'});
const dest=resolve(output,version);
fs.mkdirSync(dest,{recursive:true});
for(const path of fs.readdirSync(out))fs.copyFileSync(join(out,path),join(dest,path),fs.constants.COPYFILE_EXCL);
