import {describe,expect,it} from 'vitest';
import {detectPartyUploadText} from './partyUploadClassification';

describe('Clasificación al cargar sin nombre de archivo ni proveedor externo',()=>{
  it('el rótulo CURP dentro del acta no la convierte en constancia',()=>{
    expect(detectPartyUploadText('ACTA DE NACIMIENTO\nEntidad de registro\nClave Única de Registro de Población\nDatos de filiación')).toBe('ACTA_NACIMIENTO');
  });
  it('distingue la constancia CURP de una referencia en otro documento',()=>{
    expect(detectPartyUploadText('Clave Única de Registro de Población\nCURP Certificada')).toBe('CURP');
    expect(detectPartyUploadText('Indicaciones: favor de adjuntar CURP, pasaporte y comprobante de domicilio.')).toBeUndefined();
  });
  it('deja revisión manual para dos encabezados documentales inequívocos',()=>{
    expect(detectPartyUploadText('ACTA DE NACIMIENTO\nDatos de filiación\nConstancia de situación fiscal\nCédula de identificación fiscal')).toBeUndefined();
  });
  it('no reclasifica el Anexo como el pasaporte que transcribe',()=>{
    const form='ANEXO 3\nApellido paterno: PRUEBA\nNombre(s): ELENA\nDatos generales\nIdentificación oficial\nPasaporte\nNúmero de pasaporte: SOLO PRUEBA';
    expect(detectPartyUploadText(form)).toBe('GENERALES');
  });
});
