import type { Address } from "../api";

export function AddressFields({ value, onChange }: { value: Address; onChange: (a: Address) => void }) {
  const field = (key: keyof Address, label: string, autoComplete: string, className = "") => (
    <label className={`block font-medium ${className}`}>
      {label}
      <input
        required
        maxLength={80}
        autoComplete={autoComplete}
        className="field mt-1 block w-full font-normal"
        value={value[key]}
        onChange={(e) => onChange({ ...value, [key]: e.target.value })}
      />
    </label>
  );
  return (
    <div className="grid grid-cols-2 gap-3">
      {field("line1", "Street", "address-line1", "col-span-2")}
      {field("city", "City", "address-level2", "col-span-2")}
      {field("region", "State", "address-level1")}
      {field("postcode", "ZIP", "postal-code")}
    </div>
  );
}
