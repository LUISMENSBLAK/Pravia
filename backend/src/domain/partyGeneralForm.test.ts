import { describe, expect, it } from 'vitest';
import { readPartyGeneralForm } from './partyGeneralForm';

const form = (...rows: string[]) => [
  'ANEXO 3: FORMATO INDIVIDUAL SINTÉTICO',
  'Apellido paterno (Last Name): MUESTRA',
  'Apellido materno (Mother’s Last Name): N/A',
  'Nombre(s) (First Name): PERSONA',
  'Datos generales (General Data)',
  ...rows,
].join('\n');

describe('Generales del titular en Anexo 3', () => {
  it('lee campos rotulados de un formulario bilingüe y conserva sus fragmentos', () => {
    const data = readPartyGeneralForm(form(
      'Estado Civil (Marital Status): SOLTERA', 'Correo electrónico (Email address): contacto@example.test',
      'Número(s) de teléfono celular (Mobile Phone): 555 010 0100', 'Fecha de nacimiento: 04 de enero de 1985',
      'Escolaridad: Licenciatura', 'Ocupación: Arquitectura',
      'Régimen matrimonial: N/A',
    ));
    expect(data).toEqual(expect.arrayContaining([
      { campo: 'estado_civil', valor: 'SOLTERA', fragmento: 'Estado Civil (Marital Status): SOLTERA' },
      expect.objectContaining({ campo: 'correo', valor: 'contacto@example.test' }),
      expect.objectContaining({ campo: 'telefono', valor: '555 010 0100' }),
      expect.objectContaining({ campo: 'fecha_nacimiento', valor: '04 de enero de 1985' }),
      expect.objectContaining({ campo: 'escolaridad', valor: 'Licenciatura' }),
      expect.objectContaining({ campo: 'ocupacion', valor: 'Arquitectura' }),
    ]));
    expect(data.some(entry => ['apellido_materno', 'regimen_matrimonial'].includes(entry.campo))).toBe(false);
  });

  it('no toma teléfonos de referencias, correos del representante ni clasifica la pregunta de actividad combinada', () => {
    const data = readPartyGeneralForm(form(
      'Número(s) de teléfono celular (Mobile Phone): Manifestado en identificación',
      'Estado Civil: SOLTERO O CASADO',
      'Actividad, ocupación, profesión, actividad o giro del negocio al que se dedique (Occupation): SERVICIOS',
      'Datos del representante',
      'Correo electrónico: representante@example.test',
      'Teléfono: 5550100100',
    ));
    expect(data.map(({ campo }) => campo)).toEqual(['nombre', 'apellido_paterno']);
  });

  it('no escoge entre dos teléfonos, dos estados distintos ni un formulario sin titular acreditado', () => {
    const contradictory = readPartyGeneralForm(form('Teléfono fijo: 5550100100', 'Celular: 5550100200', 'Estado civil: Soltero', 'Estado civil: Casado', 'Fecha de nacimiento: 31/02/1985'));
    expect(contradictory.map(({ campo }) => campo)).toEqual(['nombre', 'apellido_paterno']);
    expect(readPartyGeneralForm('ANEXO 3\nDatos generales\nEstado civil: Soltero')).toEqual([]);
    expect(readPartyGeneralForm(form('Estado civil: Soltero').replace('ANEXO 3', 'Anotaciones'))).toEqual([]);
  });
});
