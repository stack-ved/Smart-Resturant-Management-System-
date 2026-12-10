import { jsPDF } from 'jspdf';
import type { ReceiptDocument } from '@rms/shared';

export function buildReceiptPdfDoc(receipt: ReceiptDocument): jsPDF {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  let y = 44;
  const left = 44;
  const right = 550;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.text(receipt.restaurant.name, left, y);
  y += 18;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  const contactParts = [
    receipt.restaurant.address,
    receipt.restaurant.phone ? `Tel: ${receipt.restaurant.phone}` : '',
    receipt.restaurant.email,
  ].filter(Boolean);
  if (contactParts.length > 0) {
    doc.text(contactParts.join(' · '), left, y);
    y += 14;
  }

  if (receipt.restaurant.receiptHeader) {
    doc.text(receipt.restaurant.receiptHeader, left, y);
    y += 14;
  }

  doc.setDrawColor(210);
  doc.line(left, y, right, y);
  y += 18;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text(`Receipt: ${receipt.receiptNumber}`, left, y);
  doc.text(`Bill: ${receipt.billNumber}`, 320, y);
  y += 16;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(`Table: ${receipt.tableNumber} (${receipt.billType})`, left, y);
  doc.text(`Date: ${new Date(receipt.issuedAt).toLocaleString()}`, 320, y);
  y += 14;
  doc.text(`Customer: ${receipt.customerName}`, left, y);
  doc.text(`Orders: ${receipt.orderNumbers.join(', ')}`, 320, y);
  y += 18;

  doc.line(left, y, right, y);
  y += 16;

  doc.setFont('helvetica', 'bold');
  doc.text('Item', left, y);
  doc.text('Qty', 330, y, { align: 'right' });
  doc.text('Unit', 430, y, { align: 'right' });
  doc.text('Total', right, y, { align: 'right' });
  y += 10;
  doc.line(left, y, right, y);
  y += 14;

  doc.setFont('helvetica', 'normal');
  for (const item of receipt.items) {
    const label = `${item.itemNameEn}${item.sizeName ? ` (${item.sizeName})` : ''}`;
    doc.text(label, left, y);
    doc.text(String(item.quantity), 330, y, { align: 'right' });
    doc.text(`Rs. ${(item.unitPrice + item.addonsTotal).toFixed(2)}`, 430, y, { align: 'right' });
    doc.text(`Rs. ${item.lineTotal.toFixed(2)}`, right, y, { align: 'right' });
    y += 14;

    if (item.addons.length > 0) {
      doc.setFontSize(8);
      doc.text(`  + ${item.addons.map((a) => `${a.nameEn} (Rs. ${a.price})`).join(', ')}`, left, y);
      y += 12;
      doc.setFontSize(9.5);
    }

    if (y > 740) {
      doc.addPage();
      y = 44;
    }
  }

  y += 6;
  doc.line(left, y, right, y);
  y += 16;

  const summaryRows: Array<[string, string]> = [
    ['Subtotal', `Rs. ${receipt.subtotal.toFixed(2)}`],
  ];
  if (receipt.discountAmount > 0) {
    summaryRows.push(['Discount', `-Rs. ${receipt.discountAmount.toFixed(2)}`]);
  }
  if (receipt.serviceChargeAmount > 0) {
    summaryRows.push([
      `Service Charge (${receipt.serviceChargePercent}%)`,
      `Rs. ${receipt.serviceChargeAmount.toFixed(2)}`,
    ]);
  }
  summaryRows.push([`VAT (${receipt.vatPercent}%)`, `Rs. ${receipt.vatAmount.toFixed(2)}`]);

  for (const [k, v] of summaryRows) {
    doc.text(k, 360, y);
    doc.text(v, right, y, { align: 'right' });
    y += 14;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text('Final Total', 360, y + 2);
  doc.text(`Rs. ${receipt.totalAmount.toFixed(2)}`, right, y + 2, { align: 'right' });
  y += 22;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(`Payment Method: ${receipt.paymentMethod}`, left, y);
  doc.text(`Status: ${receipt.paymentStatus}`, 320, y);
  y += 14;
  if (receipt.transactionReference) {
    doc.text(`Transaction Reference: ${receipt.transactionReference}`, left, y);
    y += 14;
  }

  if (receipt.restaurant.receiptFooter) {
    y += 14;
    doc.setFont('helvetica', 'italic');
    doc.text(receipt.restaurant.receiptFooter, left, y);
  }

  return doc;
}

export function downloadReceiptPdf(receipt: ReceiptDocument): void {
  const doc = buildReceiptPdfDoc(receipt);
  doc.save(`${receipt.receiptNumber}.pdf`);
}
