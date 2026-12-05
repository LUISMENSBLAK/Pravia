"""Import the supplied blank Word V1 pack. Replace data runs only, by table and cell.
Never use an uploaded client record or replace all asterisks in a document.
Usage: python import-party-forms.py path/to/blank-pack.zip
"""
import io
import sys
import zipfile
from pathlib import Path
from lxml import etree as ET

OUT = Path(__file__).resolve().parents[1] / 'assets' / 'party-forms'
NS = {'w':'http://schemas.openxmlformats.org/wordprocessingml/2006/main'}
address = ['calle','numeros','colonia','municipio','localidad','estado','codigo_postal','pais']
def addr(prefix): return [prefix+'_'+v for v in address]
forms = {
 'PF': ('PRAVIA_ANEXO_3_PERSONA_FISICA_VERSION_1.docx', {
   1:['nombre','apellidos','fecha_nacimiento','pais_nacimiento','nacionalidad','ocupacion_actividad','estado_regimen','conyuge','rfc','curp'],
   2:addr('particular'),3:['tipo_identificacion','autoridad_emisora','folio_identificacion','fecha_vencimiento','calidad_migratoria',None],
   # Table 5 is correspondence in Mexico, not the tax address.
   4:['telefono','correo']}),
 'PM': ('PRAVIA_ANEXO_4_PERSONA_MORAL_VERSION_1.docx', {
   1:['razon_social','fecha_constitucion','nacionalidad','actividad_objeto','rfc','telefono','correo',None],
   2:addr('social'),3:['constitucion','fedatario','folio_mercantil',None],
   4:['nombre_representante','nacimiento_representante','ids_representante','facultades','identificacion_representante','vencimiento_representante','instrumento_representante']}),
 'CADENA': ('PRAVIA_CADENA_TITULARIDAD_Y_CONTROL_VERSION_1.docx',{
   1:['razon_social','rfc',None,None,None,None],
   4:['rama','entidad_poseida','sociedad',None,None,'rfc_eslabon','fiscal_eslabon','directa',None,None,None,'folio_eslabon',None,'vinculo','indirecta'],
   5:[None,None,'control',None,None]}),
}
forms['VISITANTE']=('PRAVIA_ANEXO_5_EXTRANJERA_VISITANTE_VERSION_1.docx',forms['PF'][1])
def compile_doc(src,mapping,kind):
 with zipfile.ZipFile(io.BytesIO(src)) as doc:
  tree=ET.fromstring(doc.read('word/document.xml'))
  tables=tree.xpath('./w:body/w:tbl',namespaces=NS)
  def set_value(cell,key):
   slots=cell.xpath('.//w:t[text()="*****"]',namespaces=NS)
   assert len(slots)==1, (kind,key)
   slots[0].text='{{'+key+'}}'
  for index,keys in mapping.items():
   cells=tables[index].xpath('./w:tr/w:tc',namespaces=NS)
   assert len(cells)>=len(keys),(kind,index,len(cells),len(keys))
   for cell,key in zip(cells,keys):
    if key:set_value(cell,key)
  if kind in ['CADENA','PM']:
   loop='eslabones' if kind=='CADENA' else 'representantes'
   for value,before in [('{{#'+loop+'}}',True),('{{/'+loop+'}}',False)]:
    el=ET.Element('{'+NS['w']+'}p')
    run=ET.SubElement(el,'{'+NS['w']+'}r')
    ET.SubElement(run,'{'+NS['w']+'}t').text=value
    (tables[4].addprevious if before else tables[4].addnext)(el)
  if kind=='CADENA':
   # A break in an empty paragraph can spill onto its own page after
   # repeating intermediate companies. Start the heading on a new page instead.
   for br in tree.xpath('./w:body/w:p[w:r/w:br[@w:type="page"]]',namespaces=NS):
    heading=br.getnext()
    assert heading is not None and ''.join(heading.xpath('.//w:t/text()',namespaces=NS)).startswith('CADENA |')
    props=heading.find('w:pPr',NS)
    if props is None:
     props=ET.Element('{'+NS['w']+'}pPr');heading.insert(0,props)
    style=props.find('w:pStyle',NS)
    page_break=ET.Element('{'+NS['w']+'}pageBreakBefore')
    if style is None:props.insert(0,page_break)
    else:style.addnext(page_break)
    br.getparent().remove(br)
   for index,loop,keys in [(2,'directos',['titular','capital','voto','soporte']),(3,'finales',['titular','participacion','criterio','referencia'])]:
    rows=tables[index].xpath('./w:tr',namespaces=NS)
    for cell,key in zip(rows[1].xpath('./w:tc',namespaces=NS),keys):set_value(cell,key)
    texts=rows[1].xpath('.//w:t',namespaces=NS)
    texts[0].text='{{#'+loop+'}}'+texts[0].text
    texts[-1].text+='{{/'+loop+'}}'
    for row in rows[2:]: tables[index].remove(row)
  # A separate supplementary section keeps spouse IDs and social/fiscal
  # addresses out of unrelated questions and out of declaration/signature cells.
  body=tree.find('w:body',NS)
  for value in ['Datos complementarios de la ficha PRAVIA','{{complemento}}']:
   el=ET.Element('{'+NS['w']+'}p')
   run=ET.SubElement(el,'{'+NS['w']+'}r')
   ET.SubElement(run,'{'+NS['w']+'}t').text=value
   sect=body.find('w:sectPr',NS)
   if sect is None:body.append(el)
   else:sect.addprevious(el)
  out=io.BytesIO()
  with zipfile.ZipFile(out,'w') as new:
   for entry in doc.infolist():
    new.writestr(entry,ET.tostring(tree,encoding='UTF-8',xml_declaration=True,standalone=True) if entry.filename=='word/document.xml' else doc.read(entry))
  return out.getvalue()
if __name__=='__main__':
 OUT.mkdir(exist_ok=True)
 with zipfile.ZipFile(sys.argv[1]) as pack:
  for kind,(name,mapping) in forms.items():
   (OUT/(kind+'.docx')).write_bytes(compile_doc(pack.read(name),mapping,kind))
