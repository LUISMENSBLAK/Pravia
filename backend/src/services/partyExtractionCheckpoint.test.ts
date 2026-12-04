import {describe, expect, it} from 'vitest';
import {combinePartyCheckpoint, EXTRACTION_CHECKPOINT_KEY, loadPartyCheckpoint, makePartyCheckpoint, privateCheckpoint} from './partyExtractionCheckpoint';
import type {DocumentExtractionResult} from './openaiDocument.service';

const source = {id:'a', sha256:'one', tipo_documento:'GENERALES'};
const reading:DocumentExtractionResult = {proveedor:'QA', modelo:'test', alertas:[],
  campos:[{campo:'correo',valor:'qa@example.test',documento_id:'a',confianza:'LECTURA_CLARA'}]};

describe('PF-11 · evidencia temporal del servidor',()=>{
  it('no vuelve a publicar OCR completo, ni acepta una identidad de documento reemplazada',()=>{
    const checkpoint=makePartyCheckpoint('FISICA',[source],[{documentoId:'a'}],new Set(['a']),{
      ...reading, contenido_documental:[{documento_id:'a',texto:'not copied',confianza:'LECTURA_CLARA'}],
    });
    const draft={nombre:'QA',[EXTRACTION_CHECKPOINT_KEY]:checkpoint};
    expect(privateCheckpoint(draft)).toEqual({nombre:'QA'});
    expect(checkpoint.result).not.toHaveProperty('contenido_documental');
    expect(loadPartyCheckpoint(draft,'FISICA',[source])?.sources[0].complete).toBe(true);
    expect(loadPartyCheckpoint(draft,'MORAL',[source])).toBeUndefined();
    expect(loadPartyCheckpoint(draft,'FISICA',[{...source,sha256:'two'}])).toBeUndefined();
    expect(loadPartyCheckpoint(draft,'FISICA',[{...source,tipo_documento:'OTROS'}])).toBeUndefined();
    expect(loadPartyCheckpoint(draft,'FISICA',[])).toBeUndefined();
  });
  it('mantiene evidencia y alternativas, elimina duplicados idénticos y no mezcla identificadores',()=>{
    const first={...reading,identificadores_ine:{cic:'QA1',ocr:'A'}};
    const second={...reading,identificadores_ine:{cic:'QA2',ocr:'B'},campos:[...reading.campos,
      {...reading.campos[0],documento_id:'b',valor:'other@example.test'}]};
    const result=combinePartyCheckpoint(first,second);
    expect(result.campos.map(field=>field.documento_id)).toEqual(['a','b']);
    expect(result.identificadores_ine).toBeUndefined();
  });
});
