// Wires every checkbox with data-show-for="<input id>" to show or hide that password field.
export function wireShowPassword() {
  for (const box of document.querySelectorAll('input[data-show-for]')) {
    const field = document.getElementById(box.dataset.showFor);
    box.addEventListener('change', () => { field.type = box.checked ? 'text' : 'password'; });
  }
}
