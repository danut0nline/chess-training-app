import { h } from 'snabbdom';
import type { MaybeVNodes } from '../interfaces';

export interface Input {
  tpe: string;
  placeholder: string;
  required: boolean;
  value?: string;
}

export const makeInput = (opts: Partial<Input>): Input => ({
  tpe: 'text',
  placeholder: '',
  required: false,
  ...opts,
});

export const input = (id: string, opts: Partial<Input> = {}) => {
  const i = makeInput(opts);
  return h(`input#${id}.form-control`, {
    attrs: {
      name: id,
      type: i.tpe,
      placeholder: i.placeholder,
      ...(i.value ? { value: i.value } : {}),
      ...(i.required ? { required: true } : {}),
    },
  });
};

export const label = (label: string, id?: string) =>
  h(`label.form-label`, id ? { attrs: { for: id } } : {}, label);

export const form = (onSubmit: (form: FormData) => void, content: MaybeVNodes) =>
  h(
    'form#endpoint-form.mt-5',
    {
      on: {
        submit: (e: Event) => {
          e.preventDefault();
          onSubmit(new FormData(e.target as HTMLFormElement));
        },
      },
    },
    content,
  );

export const submit = (label: string) =>
  h('button.btn.btn-primary.btn-lg.mt-3', { attrs: { type: 'submit' } }, label);
