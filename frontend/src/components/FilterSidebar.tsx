"use client";

import React from "react";

export interface FacetOption {
  key: string;
  label?: string;
  count: number;
  selected: boolean; // still accepted, but we don't rely on it for 'checked'
}

interface Props {
  // facet options from backend (with counts)
  categories: FacetOption[];
  brands: FacetOption[];
  priceRanges: FacetOption[];
  color: FacetOption[];
  size: FacetOption[];
  material: FacetOption[];
  memory: FacetOption[];

  // local (parent) selection state — NEW
  selectedCategories: string[];
  selectedBrands: string[];
  selectedColor: string[];
  selectedSize: string[];
  selectedMaterial: string[];
  selectedMemory: string[];
  selectedPriceKey?: string | null;

  // callbacks
  onCategoryChange: (keys: string[]) => void;
  onBrandChange: (keys: string[]) => void;
  onPriceChange: (key: string) => void;
  onColorChange: (keys: string[]) => void;
  onSizeChange: (keys: string[]) => void;
  onMaterialChange: (keys: string[]) => void;
  onMemoryChange: (keys: string[]) => void;
}

export default function FilterSidebar({
                                        categories,
                                        brands,
                                        priceRanges,
                                        color,
                                        size,
                                        material,
                                        memory,
                                        selectedCategories,
                                        selectedBrands,
                                        selectedColor,
                                        selectedSize,
                                        selectedMaterial,
                                        selectedMemory,
                                        selectedPriceKey,
                                        onCategoryChange,
                                        onBrandChange,
                                        onPriceChange,
                                        onColorChange,
                                        onSizeChange,
                                        onMaterialChange,
                                        onMemoryChange,
                                      }: Props) {
  // strongly-typed sections using the parent's selected arrays
  const sections: Array<{
    title: string;
    options: FacetOption[];
    selectedKeys: string[];
    onChange: (keys: string[]) => void;
    multiSelect: boolean;
  }> = [
    {title: "Categories", options: categories, selectedKeys: selectedCategories, onChange: onCategoryChange, multiSelect: true},
    {title: "Brands", options: brands, selectedKeys: selectedBrands, onChange: onBrandChange, multiSelect: true},
    {title: "Color", options: color, selectedKeys: selectedColor, onChange: onColorChange, multiSelect: true},
    {title: "Size", options: size, selectedKeys: selectedSize, onChange: onSizeChange, multiSelect: true},
    {title: "Material", options: material, selectedKeys: selectedMaterial, onChange: onMaterialChange, multiSelect: true},
    {title: "Memory", options: memory, selectedKeys: selectedMemory, onChange: onMemoryChange, multiSelect: true},
  ];

  return (
    <aside className="w-64 bg-white p-4 rounded shadow space-y-6">
      {sections.map(({title, options, selectedKeys, onChange, multiSelect}) => (
        <div key={title}>
          <h4 className="font-semibold mb-2">{title}</h4>
          {options.map((opt) => {
            const isChecked = selectedKeys.includes(opt.key);
            const inputType = multiSelect ? "checkbox" : "radio";
            const inputId = `${title}-${opt.key}`;

            return (
              <label key={opt.key} htmlFor={inputId} className="flex items-center gap-2 mb-1 cursor-pointer">
                <input
                  id={inputId}
                  type={inputType}
                  name={multiSelect ? undefined : title}
                  checked={isChecked}
                  onChange={() => {
                    if(multiSelect) {
                      const next = isChecked
                        ? selectedKeys.filter((k) => k !== opt.key)
                        : [...selectedKeys, opt.key];
                      onChange(next);
                    } else {
                      onChange([opt.key]);
                    }
                  }}
                  className="mr-2"
                />
                <span className="flex-1">
                  {opt.label ?? opt.key} <span className="text-gray-500">({opt.count})</span>
                </span>
              </label>
            );
          })}
        </div>
      ))}

      {/* Price as radio group, controlled by selectedPriceKey */}
      <div>
        <h4 className="font-semibold mb-2">Price</h4>
        {priceRanges.map((opt) => {
          const inputId = `Price-${opt.key}`;
          return (
            <label key={opt.key} htmlFor={inputId} className="flex items-center gap-2 mb-1 cursor-pointer">
              <input
                id={inputId}
                type="radio"
                name="Price"
                checked={selectedPriceKey === opt.key}
                onChange={() => onPriceChange(opt.key)}
                className="mr-2"
              />
              <span className="flex-1">
                {opt.label} <span className="text-gray-500">({opt.count})</span>
              </span>
            </label>
          );
        })}
      </div>
    </aside>
  );
}
