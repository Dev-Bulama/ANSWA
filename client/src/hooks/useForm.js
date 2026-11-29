import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';

/**
 * Tiny form helper: values, field errors from the API, submit via mutation.
 * onSuccess receives the response. Unknown errors are toasted.
 */
export function useForm(initial, mutationFn, { onSuccess, successMessage } = {}) {
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState(null);
  const mutation = useMutation({
    mutationFn,
    onSuccess: (data) => {
      setErrors({});
      setFormError(null);
      if (successMessage) toast.success(successMessage);
      onSuccess?.(data);
    },
    onError: (err) => {
      setErrors(err.fields ?? {});
      if (!Object.keys(err.fields ?? {}).length) setFormError(err);
    },
  });
  const bind = (name, { type } = {}) => ({
    name,
    value: type === 'checkbox' ? undefined : (values[name] ?? ''),
    checked: type === 'checkbox' ? Boolean(values[name]) : undefined,
    onChange: (e) => {
      const v = type === 'checkbox' ? e.target.checked : e.target.value;
      setValues((s) => ({ ...s, [name]: v }));
      if (errors[name]) setErrors((er) => ({ ...er, [name]: undefined }));
    },
    invalid: Boolean(errors[name]),
  });
  return {
    values,
    setValues,
    errors,
    formError,
    setFormError,
    bind,
    submitting: mutation.isPending,
    onSubmit: (e) => {
      e?.preventDefault();
      setFormError(null);
      mutation.mutate(values);
    },
  };
}
