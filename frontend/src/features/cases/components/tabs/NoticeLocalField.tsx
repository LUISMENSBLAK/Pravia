import { useId, useRef, useState } from 'react';
import type { H6NoticeFieldSchema } from '../../../compliance/compliance.service';
import styles from '../../Expedientes.module.css';

const fieldType = (field: H6NoticeFieldSchema) => ['object', 'array'].includes(field.type || '') ? field.type : field.input_type || field.type || 'text';
const section = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const rows = (value: unknown) => Array.isArray(value) ? value.map(section) : [];
const visible = (field: H6NoticeFieldSchema, value: Record<string, unknown>) => !field.show_when || field.show_when.values.includes(String(value[field.show_when.key] ?? ''));
const blank = (value: unknown) => value == null || (typeof value === 'string' && !value.trim());

export function missingNoticeField(field: H6NoticeFieldSchema, value: unknown, depth = 0): boolean {
  if (depth > 4) return true;
  const type = fieldType(field);
  if (type !== 'object' && type !== 'array') return Boolean(field.required && blank(value));
  if ((type === 'array' ? !rows(value).length : blank(value))) return Boolean(field.required);
  const items = type === 'array' ? rows(value) : [section(value)];
  return items.some(row => (field.children || []).some(child => visible(child, row) && missingNoticeField(child, row[child.key], depth + 1)));
}

function SectionFields({ fields, value, change, depth }: { fields: H6NoticeFieldSchema[]; value: Record<string, unknown>; change(next: Record<string, unknown>): void; depth: number }) {
  return <div className={styles.h6StructuredGrid}>{fields.filter(field => visible(field, value)).map(field =>
    <NoticeLocalField key={field.key} field={field} value={value[field.key]} depth={depth} change={next => {
      const updated = { ...value, [field.key]: next };
      for (const dependent of fields) if (!visible(dependent, updated)) delete updated[dependent.key];
      change(updated);
    }} />)}</div>;
}

export function NoticeLocalField({ field, value, change, depth = 0 }: { field: H6NoticeFieldSchema; value: unknown; change(next: unknown): void; depth?: number }) {
  const errorId = useId();
  const [touched, setTouched] = useState(false);
  const group = useRef<HTMLFieldSetElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const label = field.label || field.key;
  const type = fieldType(field);
  const title = <>{label}{field.required ? ' *' : ''}</>;
  if (type === 'array' || type === 'object') {
    if (!field.children?.length || depth >= 4) return <p role="note" className={styles.h6StructuredField}>{label}: esta sección no tiene campos configurados para captura.</p>;
    if (type === 'object') {
      return <fieldset className={styles.h6StructuredField}><legend>{title}</legend>
        <SectionFields fields={field.children} value={section(value)} change={change} depth={depth + 1} />
        {!field.required && !blank(value) && <button type="button" onClick={() => change('')}>Limpiar {label.toLocaleLowerCase('es-MX')}</button>}
      </fieldset>;
    }
    const items = rows(value);
    return <fieldset className={styles.h6StructuredField} ref={group}><legend>{title}</legend>
      {items.length === 0 && <p>Aún no has agregado registros.</p>}
      {items.map((item, index) => <fieldset key={index} className={styles.h6StructuredRow} data-notice-row>
        <legend>Registro {index + 1}</legend>
        <SectionFields fields={field.children!} value={item} depth={depth + 1}
          change={next => change(items.map((existing, position) => position === index ? next : existing))} />
        <button type="button" aria-label={`Quitar registro ${index + 1} de ${label}`} onClick={() => {
          change(items.filter((_, position) => position !== index));
          add.current?.focus();
        }}>Quitar registro</button>
      </fieldset>)}
      <button ref={add} type="button" disabled={items.length >= 100} aria-label={`Agregar registro a ${label}`} onClick={() => {
        change([...items, {}]);
        requestAnimationFrame(() => group.current?.querySelectorAll(':scope > [data-notice-row]')[items.length]?.querySelector<HTMLElement>('input, select')?.focus());
      }}>Agregar registro</button>
    </fieldset>;
  }
  const invalid = touched && missingNoticeField(field, value);
  const inputProps = { 'aria-required': field.required || undefined, 'aria-invalid': invalid || undefined, 'aria-describedby': invalid ? errorId : undefined, onBlur: () => setTouched(true) };
  return <label><span>{title}</span>{type === 'boolean'
    ? <input {...inputProps} type="checkbox" checked={value === true} onChange={event => change(event.target.checked)} />
    : field.options?.length ? <select {...inputProps} value={String(value ?? '')} onChange={event => change(event.target.value)}>
      <option value="">Selecciona</option>{field.options.map(option => {
        const key = String(typeof option === 'string' ? option : option.value);
        return <option key={key} value={key}>{typeof option === 'string' ? option : option.label || key}</option>;
      })}
    </select>
    : <input {...inputProps} type={type === 'date' ? 'date' : type === 'number' || type === 'integer' ? 'number' : 'text'}
      maxLength={field.max_length} value={String(value ?? '')} onChange={event => change(event.target.value)} />}
    {invalid && <span id={errorId} className={styles.h6FieldError} role="alert">Completa {label.toLocaleLowerCase('es-MX')}.</span>}
  </label>;
}
