import type { Address } from "../api";

export function AddressFields({ value, onChange }: { value: Address; onChange: (a: Address) => void }) {
  const field = (key: keyof Address, label: string, autoComplete: string, className = "", rules: { pattern?: string; title?: string } = {}) => (
    <label className={`label ${className}`}>
      {label}
      <input
        required
        maxLength={80}
        autoComplete={autoComplete}
        className="field"
        value={value[key]}
        {...rules}
        onChange={(e) => onChange({ ...value, [key]: e.target.value })}
      />
    </label>
  );
  return (
    <div className="grid grid-cols-2 gap-3">
      {field("line1", "Street", "address-line1", "col-span-2")}
      {field("city", "City", "address-level2", "col-span-2")}
      {field("region", "State", "address-level1")}
      {field("postcode", "ZIP", "postal-code", "", { pattern: "\\s*[A-Za-z0-9 \\-]{3,10}\\s*", title: "3 to 10 letters or digits" })}
    </div>
  );
}
