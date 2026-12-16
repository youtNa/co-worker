// V8 local-only PowerPoint round-trip test. Never opens a user deck or publishes a document.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {join} from 'node:path';
const [runtime,skill]=process.argv.slice(2);
const tools=join(skill,'container_tools');
const py=join(runtime,'python/bin/python3');
process.env.RUNTIME_NODE_MODULES=join(runtime,'node/node_modules');
const {importRuntimeModule}=await import(pathToFileURL(join(tools,'runtime_helpers.mjs')));
const {Presentation,PresentationFile}=await importRuntimeModule('@oai/artifact-tool');
const {makeSpeakerNotesParagraphs,finalizePresentation,applyPresentationChartFont}=await import(pathToFileURL(join(tools,'artifact_tool_utils.mjs')));
const {defineLayoutSlot,fillLayoutSlot}=await import(pathToFileURL(join(tools,'native_layout_slots.mjs')));
const workspaceDir=fs.mkdtempSync('/private/tmp/coworker-slides-');
console.log(workspaceDir);
const out=join(workspaceDir,'versions');
fs.mkdirSync(out);
const family='Hiragino Sans GB';
const fontPolicy={basis:'design',families:[family]};
const source='虚构台账 B3，100 张发票中系统匹配 84 张，人工复核 16 张。';
const text=(file,value)=>fs.writeFileSync(join(workspaceDir,file),value,{flag:'wx'});
text('资料.md','B1 财务逐张对照订单，试点成本 80 元。\nB2 系统按订单号匹配，异常交给人工。\n'+source);
text('提纲.md','原流程与试点范围\n\n发票处理记录\n\n异常复核和后续取样');
text('案例.md','财务原先逐张比对发票与订单。试点中，系统按订单号匹配了 84 张发票，其余 16 张交给财务复核。现有记录无法确定节省的工时。');
const p=Presentation.create({slideSize:{width:1280,height:720}});
const style=(size,bold,color='#103349')=>({typeface:family,fontSize:size+'pt',bold,color});
function slot(layout,name,type,index,top,height,fmt){
  return defineLayoutSlot(layout,{name,type,index,position:{left:84,top,width:1112,height},style:{...fmt,verticalAlignment:'middle'}});
}
const cover=p.layouts.add('Plain text specimen');
const title=slot(cover,'Title','title',0,245,112,style(48,true,'#FFFFFF'));
const audience=slot(cover,'Audience','body',1,380,70,style(20,false,'#9BE6DD'));
const body=p.layouts.add('Comparison specimen');
const head=slot(body,'Title','title',0,58,95,style(32,true));
const detail=slot(body,'Body','body',1,208,146,style(24,false));
const next=slot(body,'Follow-up','body',2,394,146,style(21,false,'#08685F'));
function page(layout,items,ref){
  const s=p.slides.add({layoutId:layout.id});
  s.background.fill=layout===cover?'#103349':'#FFFFFF';
  for(const [field,line] of items)fillLayoutSlot(s,field,line);
  s.speakerNotes.text=makeSpeakerNotesParagraphs({sources:[ref]});
  return s;
}
page(cover,[[title,'发票对账试点'],[audience,'财务组内部复盘（虚构案例）']],'虚构项目 B，试点记录 B1 至 B3。');
const second=page(body,[[head,'系统按订单号匹配发票'],[detail,'过去，财务人员逐张核对发票和订单。'],[next,'试点成本为 80 元。']],'虚构记录 B1、B2。');
const third=page(body,[[head,'100 张发票中，16 张需要人工复核']],source);
const chart=third.charts.add('bar',{position:{left:95,top:192,width:1060,height:435},
  categories:['系统匹配','人工复核'],series:[{name:'发票数量（张）',values:[84,16],fill:'#087B72'}],
  hasLegend:false,dataLabels:{showValue:true,position:'outEnd',textStyle:style(18,true)},
  xAxis:{textStyle:style(17,false)},yAxis:{min:0,max:100,textStyle:style(16,false)}});
applyPresentationChartFont(chart,{fontFamily:family});
const fourth=page(body,[[head,'财务人员负责复核异常发票'],[detail,'当前记录只区分处理方式，无法据此推算节省的工时。'],[next,'建议下一轮记录处理时间和成本。']],source);
async function version(n){
  const candidatePath=join(workspaceDir,'draft'+n+'.pptx'), finalPath=join(out,'v'+n+'.pptx');
  await (await PresentationFile.exportPptx(p)).save(candidatePath);
  const parts=execFileSync('/usr/bin/unzip',['-Z1',candidatePath],{encoding:'utf8'}).split('\n').filter(x=>/\/charts\/chart\d+\.xml$/.test(x));
  assert.equal(parts.length,1);
  // This runtime already embeds the native chart workbook. Preserve its ranges and add the source.
  execFileSync(py,['-c',String.raw`
from zipfile import ZipFile
from openpyxl import load_workbook
from openpyxl.styles import Font
import sys,io
path,note,font=sys.argv[1:]
with ZipFile(path) as z: files={name:z.read(name) for name in z.namelist()}
key,=[name for name in files if name.endswith('.xlsx')]
book=load_workbook(io.BytesIO(files[key]))
sheet=book.active
sheet['A1']='处理方式'
sheet['A5']='Source: '+note
sheet.column_dimensions['A'].width=70
sheet.column_dimensions['B'].width=22
for row in sheet:
    for cell in row:
        if cell.value is not None: cell.font=Font(name=font,size=12)
data=io.BytesIO()
book.save(data)
files[key]=data.getvalue()
with ZipFile(path,'w',compression=8) as z:
    for name,content in files.items(): z.writestr(name,content)
`,candidatePath,source,family]);
  await finalizePresentation({workspaceDir,candidatePath,finalPath,pythonExecutable:py,fontPolicy,
    integrityValidatorPath:join(tools,'inspect_presentation_package_integrity.py'),
    layoutValidatorPath:join(tools,'inspect_presentation_layout_geometry.py'),
    layoutArgs:['--expected-slide-size-emu','12192000,6858000','--validate-bullet-geometry'],
    requiredNativeChartOwnerSlides:[3],requiredEmbeddedWorkbookChartOwnerSlides:[3],explicitTotalSlideCount:4,
    
    verifyArtifactToolImport:true,receiptPath:join(workspaceDir,'receipt'+n+'.json')});
  console.log('finalized',n);
}
await version(1);
function edit(slide,from,to){
  const matches=slide.shapes.items.filter(x=>x.text.toString()===from);
  assert.equal(matches.length,1);matches[0].text.replace(from,to);
}
edit(second,'试点成本为 80 元。','系统自动核对订单号，财务人员接手无法匹配的发票。');
edit(fourth,'建议下一轮记录处理时间和成本。','建议下一轮分别记录两种处理方式的耗时。');
await version(2);
text('fonts.conf','<fontconfig><dir>/System/Library/Fonts</dir><cachedir>'+workspaceDir+'/fontcache</cachedir></fontconfig>');
execFileSync(join(runtime,'bin/override/soffice'),['-env:UserInstallation='+pathToFileURL(join(workspaceDir,'office')).href,
  '--headless','--convert-to','pdf','--outdir',workspaceDir,join(out,'v1.pptx'),join(out,'v2.pptx')],{timeout:90000,env:{...process.env,FONTCONFIG_FILE:join(workspaceDir,'fonts.conf'),XDG_CACHE_HOME:workspaceDir}});
execFileSync(py,['-c',String.raw`
from pathlib import Path
from zipfile import ZipFile
import io, hashlib, shutil, openpyxl, pypdfium2
from lxml import etree
def check(n):
    deck=Path('versions/v%d.pptx'%n)
    pdf=pypdfium2.PdfDocument('v%d.pdf'%n)
    assert len(pdf)==4
    result=[]
    with ZipFile(deck) as z:
        book,=[f for f in z.namelist() if f.endswith('.xlsx')]
        wb=openpyxl.load_workbook(io.BytesIO(z.read(book)))
        cells=[c.value for row in wb.active for c in row]
        assert 84 in cells and 16 in cells and any('B3' in str(x) for x in cells), cells
        for i,page in enumerate(pdf,1):
            xml=etree.fromstring(z.read('ppt/slides/slide%d.xml'%i))
            strings=xml.xpath('//*[local-name()="t"]/text()')
            notes=z.read('ppt/notesSlides/notesSlide%d.xml'%i).decode()
            assert 'Sources' in notes and '虚构' in notes
            img=page.render(scale=4/3).to_pil()
            assert len(img.getcolors(200000))>10,('blank page',n,i)
            img.save('v%d-page%d.png'%(n,i))
            assert strings and (n==1 or '成本' not in ''.join(strings))
            assert '90%' not in ''.join(strings)
            result.append((strings,hashlib.sha256(img.tobytes()).hexdigest()))
    return result
a,b=check(1),check(2)
for j in (0,1):
    changed=[k+1 for k in range(4) if a[k][j]!=b[k][j]]
    assert changed==[2,4],changed
original=Path('versions/v1.pptx')
shutil.copyfile(original,'restored.pptx')
assert original.read_bytes()==Path('restored.pptx').read_bytes()
print('PASS v1/v2, editable chart and data, changed text and pixels on [2,4], restore')
`],{cwd:workspaceDir,stdio:'inherit'});
text('变更.md','第 2 页删除试点成本，补充异常分工。第 4 页将下一轮取样范围限定为处理耗时。第 1、3 页文字和渲染像素一致。');
