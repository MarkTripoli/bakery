export function chooseFiles(
  { multiple }: { readonly multiple: boolean },
  chosen: (files: readonly File[]) => void,
): void {
  const picker = document.createElement("input");
  picker.type = "file";
  picker.multiple = multiple;
  picker.onchange = () => {
    const files = [...(picker.files ?? [])];
    if (files.length > 0) chosen(files);
  };
  picker.click();
}
