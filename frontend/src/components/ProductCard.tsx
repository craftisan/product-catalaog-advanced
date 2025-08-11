"use client";

import React from "react";
import Link from "next/link";

interface Props {
  id: string;
  name: string;
  price: number;
  imageUrl: string;
}

export default function ProductCard({ id, name, price, imageUrl }: Props) {
  return (
    <Link
      href={`/products/${id}`}
      className="bg-white shadow-md rounded overflow-hidden hover:shadow-xl hover:scale-105 transition cursor-pointer"
    >
      <img
        src={imageUrl}
        alt={name}
        className="w-full h-48 object-cover"
      />
      <div className="p-4">
        <h3 className="font-semibold text-lg truncate">{name}</h3>
        <p className="text-blue-500 font-bold mt-1">₹{price.toFixed(2)}</p>
      </div>
    </Link>
  );
}
