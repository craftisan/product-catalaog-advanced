"use client";

import React from "react";

interface Props {
  id: string;
  name: string;
  price: number;
  imageUrl: string;
}

export default function ProductCard({ name, price, imageUrl }: Props) {
  return (
    <div className="bg-white shadow rounded overflow-hidden">
      <img src={imageUrl} alt={name} className="w-full h-48 object-cover" />
      <div className="p-4">
        <h3 className="font-semibold text-lg truncate">{name}</h3>
        <p className="text-indigo-600 font-bold mt-1">₹{price.toFixed(2)}</p>
      </div>
    </div>
  );
}
